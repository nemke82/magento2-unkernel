#!/bin/sh
# Open store: starts the store with a progress bar, then Chromium on a page that shows the same progress. When
# the store is ready, that page becomes the shop.
# - OpenSearch's start is the slowest part. Its files, then Chromium's, are read ahead at once, in large reads at
#   low priority: on a first visit they come over the network, and OpenSearch alone reads them in small pieces.
# - Chromium starts once OpenSearch has done its slow part (its log says "initialized"), because both at once
#   need the same CPUs. It runs at the lowest priority, with its network service in its main process: as a
#   process of its own it crashed once while starting, and left the first page blank.
# A second Open store while one runs follows the first, instead of starting the store twice.
URL=http://localhost:8089/
D=/tmp/m2uk
mkdir -p "$D" || exit 1
WAIT=$D/starting.html
LOG=$D/start.log
LOCK=$D/open.lock
EXPECT=330 # seconds a start took on the test laptop, on a first visit; only for the bar between steps
if [ "$(id -u)" = 0 ]; then SU=; else SU="sudo -n"; fi
T0=$(date +%s)
CP=
TIMES=$D/times.log
mark() { echo "$(( $(date +%s) - T0 )) s: $1" >>"$TIMES"; }
# Reads files ahead: whole files, a few at a time, at low priority. Nothing waits for it.
prefetch() { find "$@" -type f -size +0 2>/dev/null | nice -n 10 xargs -r -P 4 -n 16 cat >/dev/null 2>&1; }
os_initialized() { grep -q '\] initialized$' /opt/opensearch/logs/stdout.log 2>/dev/null; }

if [ ! -x /usr/local/sbin/m2uk-store ]; then
	echo "This desktop has no store. Open it from the store's website, or with npm run desktop."
	exit 1
fi

# Ready means the shop answers 200 and search is up: nginx and PHP start before search does.
store_ready() {
	[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$URL")" = 200 ] &&
		curl -fs --max-time 5 'http://127.0.0.1:9200/_cluster/health?wait_for_status=yellow&timeout=1s' >/dev/null
}

# The waiting page. Chromium reloads it every few seconds; at the end it sends Chromium to the shop. Only
# fixed text and numbers go into it.
page() { # $1: extra <head>, $2: <body>
	{
		printf '<!doctype html><meta charset="utf-8"><title>Starting the store</title>%s' "$1"
		printf '<style>body{font:18px/1.55 system-ui,sans-serif;margin:12vh auto;max-width:36rem;padding:0 16px;background:#fbfaf8;color:#1d1b19}'
		printf 'h1{font-size:1.6rem;margin:0 0 1rem}.bar{height:12px;background:#e4e0da;border-radius:6px;overflow:hidden;margin:1rem 0}'
		printf '.bar i{display:block;height:100%%;background:#c2410c}.m{color:#5f5a54;font-size:.95rem}</style>%s' "$2"
	} > "$WAIT.tmp" && mv "$WAIT.tmp" "$WAIT"
}

read_mb() { awk '$3 == "wdb" { print int($6 * 512 / 1048576) }' /proc/diskstats 2>/dev/null; }

has() { grep -q "$1" "$LOG" 2>/dev/null; }

# Where the start is, from what m2uk-store printed: the step, and the part of the bar it may use.
stage() {
	if has 'store is ready'; then label="The store is ready"; lo=100; hi=100
	elif has 'waiting for opensearch'; then label="Starting search (OpenSearch), the slowest part"; lo=45; hi=97
	elif has 'starting web'; then label="Starting the web server"; lo=40; hi=45
	elif has 'starting valkey' || has 'mysqld is alive'; then label="Starting the cache"; lo=35; hi=40
	elif has 'starting mariadb'; then label="Starting the database"; lo=5; hi=35
	else label="Getting ready"; lo=0; hi=5
	fi
}

step() { # $1: a line m2uk-store prints once that step is done, $2: the step
	if has "$1"; then echo "  ✓ $2"; else echo "  · $2"; fi
}

draw() {
	el=$(( $(date +%s) - T0 ))
	stage
	pct=$(( el * 100 / EXPECT ))
	[ "$pct" -lt "$lo" ] && pct=$lo
	[ "$pct" -gt "$hi" ] && pct=$hi
	late=
	[ "$el" -gt "$EXPECT" ] && [ "$pct" -lt 100 ] && late=" This is taking longer than on our test laptop: a busy computer or a slow connection. It is still working."
	n=$(( pct * 40 / 100 ))
	bar="$(printf '%*s' "$n" '' | sed 's/ /█/g')$(printf '%*s' $(( 40 - n )) '' | sed 's/ /░/g')"
	mb=$(read_mb)
	printf '\033[H\033[2J'
	printf '\n  Starting the Magento store   %d:%02d\n\n  %s %3d%%\n\n  %s …\n\n' $(( el / 60 )) $(( el % 60 )) "$bar" "$pct" "$label"
	step 'mysqld is alive' "Database (MariaDB)"
	step 'starting web' "Cache (Valkey)"
	step 'waiting for opensearch' "Web server (nginx and PHP)"
	step 'store is ready' "Search (OpenSearch)"
	[ -n "$mb" ] && printf '\n  Read from the store'"'"'s disk: %s MB. On a first visit, most of it is downloaded now.\n' "$mb"
	[ -n "$late" ] && printf '\n %s\n' "$late"
	if [ -n "$CP" ]; then printf '\n  Chromium is starting, and opens the shop by itself.\n'
	else printf '\n  Chromium starts when search is nearly ready, and then opens the shop by itself.\n'; fi
	printf '  Keep this tab open. Nothing here needs a click.\n'
	page '<meta http-equiv="refresh" content="4">' "<h1>Starting the Magento store</h1><div class=bar><i style=\"width:$pct%\"></i></div><p>$label … <span class=m>$(( el / 60 )):$(printf '%02d' $(( el % 60 )))</span></p><p class=m>Database, cache, web server, then search, which takes longest. This page turns into the shop by itself.${mb:+ Read from the store's disk so far: $mb MB.}$late</p>"
}

ready() {
	page "<meta http-equiv=\"refresh\" content=\"0;url=$URL\">" "<h1>The store is ready</h1><p>Opening the shop…</p>"
}

chromium_start() {
	mark "chromium started"
	nice -n 19 dbus-run-session -- chromium --no-first-run --no-default-browser-check --disable-background-networking \
		--enable-features=NetworkServiceInProcess2 --new-window "file://$WAIT" >"$D/chromium.log" 2>&1 &
	CP=$!
}

# The shop is open in Chromium: stay with it, as the app's terminal does for a browser.
finish() {
	ready
	if [ -z "$CP" ] || ! kill -0 "$CP" 2>/dev/null; then chromium_start; fi
	printf '\n  The store is ready. Chromium opens the shop.\n'
	wait "$CP"
	exit 0
}

if store_ready; then
	echo "The store is already running. Opening the shop."
	finish
fi

# One start at a time. Another Open store, or one cut off without cleaning up, leaves its lock.
if ! mkdir "$LOCK" 2>/dev/null; then
	if kill -0 "$(cat "$LOCK/pid" 2>/dev/null)" 2>/dev/null; then
		echo "The store is already starting, in the store-open tab. This waits for it, then opens the shop."
		until store_ready; do sleep 5; done
		finish
	fi
	rm -rf "$LOCK" && mkdir "$LOCK" || exit 1
fi
echo $$ > "$LOCK/pid"
cancelled() {
	page "" "<h1>The start was stopped</h1><p>Open the app launcher in the dock, then Magento, and choose Open store to try again.</p>"
	rm -rf "$LOCK"
	exit 1
}
trap cancelled INT TERM HUP

: >"$LOG"
: >"$TIMES"
mark "open store"
( prefetch /opt/opensearch/app.jsa /opt/opensearch/jdk/lib /opt/opensearch/lib /opt/opensearch/modules; mark "opensearch files read"
  prefetch /usr/lib/chromium; mark "chromium files read" ) &
draw
$SU /usr/local/sbin/m2uk-store start >"$LOG" 2>&1 &
SP=$!
while kill -0 "$SP" 2>/dev/null; do
	if [ -z "$CP" ] && has 'waiting for opensearch' && os_initialized; then mark "opensearch initialized"; chromium_start; fi
	draw
	sleep 2
done
mark "store ready"
if ! wait "$SP"; then
	rm -rf "$LOCK"
	printf '\n  The store did not start. Its last messages:\n\n'
	tail -15 "$LOG" | tr -d '\000-\010\013-\037\177'
	page "" "<h1>The store did not start</h1><p>Its messages are in the terminal tab store-open. Choose Stop store, then Open store, to try again.</p>"
	exit 1
fi
rm -rf "$LOCK"
draw
finish

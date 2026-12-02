// The launcher's Magento folder. The scripts and Chromium are already on the store's disk.
import { defineGroup, type TerminalApp } from "../types.ts";

const bag = { svg: '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M5 8h14l1 13H4zM9 10V7a3 3 0 0 1 6 0v3"/>' };
const gear = { svg: '<g fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v2"/></g>' };
const key = { svg: '<g fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M14 9l2 2"/></g>' };
const play = { svg: '<path d="M8 5v14l11-7z"/>' };
const stop = { svg: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>' };
const colors: [string, string] = ["#f97316", "#9a3412"];
const on = { packages: { debian: [] }, colors };

/** Chromium in the guest. It talks to nginx directly, so cookies work as in any browser. */
const chromium = (url: string) =>
	`curl -fs -o /dev/null --max-time 600 ${url} || { echo "The store is not running. Open Start store first."; exit 1; }; ` +
	`dbus-run-session -- chromium --no-first-run --no-default-browser-check --disable-background-networking --new-window ${url}`;

const start: TerminalApp = {
	id: "store-start", title: "Start store", desc: "Start the store's services (several minutes)",
	icon: play, ...on, commands: ["$SUDO /usr/local/sbin/m2uk-store start"],
};
const front: TerminalApp = {
	id: "storefront", title: "Storefront", desc: "The shop, in Chromium inside the desktop",
	icon: bag, ...on, needs: { wayland: true }, waylandIds: ["chromium"], commands: [chromium("http://localhost:8089/")],
};
const admin: TerminalApp = {
	id: "store-admin", title: "Store admin", desc: "The admin, in Chromium inside the desktop",
	icon: gear, ...on, needs: { wayland: true }, commands: [chromium("http://localhost:8089/admin/")],
};
/** The public disk has a script that shows its demo login. On your own disk, the login is on your computer. */
const login: TerminalApp = {
	id: "store-login", title: "Admin login", desc: "The admin's user, password and current two-factor code",
	icon: key, ...on, commands: [
		"if [ -x /usr/local/sbin/m2uk-admin-login ]; then $SUDO /usr/local/sbin/m2uk-admin-login; " +
		"else echo 'The login is in ~/.local/share/magento2-unkernel/store/credentials.json on your computer.'; fi",
	],
};
const halt: TerminalApp = {
	id: "store-stop", title: "Stop store", desc: "Stop the store's services and save their data",
	icon: stop, ...on, commands: ["$SUDO /usr/local/sbin/m2uk-store stop"],
};

export default defineGroup({
	id: "store", title: "Magento", desc: "Start the store, open the shop and the admin", icon: bag, colors,
}, [start, front, admin, login, halt]);

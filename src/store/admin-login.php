<?php
// Public desktop only: shows the demo admin's login and the current two-factor code. These logins are published
// with the disk, and are the same for every visitor. Each visitor's store runs only in their own browser tab,
// with no network, so nobody else can reach it.
$c = json_decode(file_get_contents('/srv/m2uk/admin-login.json'), true);
$alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
$bits = '';
foreach (str_split($c['totpSecret']) as $ch) {
    $bits .= str_pad(decbin(strpos($alphabet, $ch)), 5, '0', STR_PAD_LEFT);
}
$key = '';
foreach (str_split($bits, 8) as $byte) {
    if (strlen($byte) === 8) $key .= chr(bindec($byte));
}
$now = time();
$hash = hash_hmac('sha1', pack('J', intdiv($now, 30)), $key, true);
$at = ord($hash[19]) & 15;
$code = (unpack('N', substr($hash, $at, 4))[1] & 0x7fffffff) % 1000000;
printf("Store admin:      http://localhost:8089/admin/\nUser:             %s\nPassword:         %s\n", $c['adminUser'], $c['adminPassword']);
printf("Two-factor code:  %06d  (enter it within about %d seconds, or open this again for a new one)\n", $code, 30 - $now % 30 + 20);
printf("Two-factor secret, for an authenticator app: %s\n", $c['totpSecret']);

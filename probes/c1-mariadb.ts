import { join } from "node:path";
import { assert, type Probe } from "../src/compat/probe.ts";

const START = `mkdir -p /run/mysqld && chown mysql:mysql /run/mysqld
  nohup mariadbd --user=mysql --bind-address=127.0.0.1 --innodb-buffer-pool-size=128M >/var/log/mariadbd.log 2>&1 &
  for i in $(seq 60); do mariadb-admin ping --silent 2>/dev/null && exit 0; sleep 1; done
  tail -20 /var/log/mariadbd.log >&2; exit 1`;

export default {
  id: "c1-mariadb",
  title: "MariaDB (guest package): queries, transactions, reboot",
  guest: { memoryMiB: 1024, diskGiB: 8 },
  async run({ dir, boot, step }) {
    const disk = join(dir, "disk.img");
    let g = await boot({ disk });
    await step("install", async () => {
      await g.install(["mariadb-server"], ["mariadb"]);
      return g.sh("mariadbd --version");
    });
    await step("start", () => g.sh(START));
    await step("InnoDB insert, index lookup and rollback", async () => {
      const out = await g.sh(`mariadb -N -e "
        CREATE DATABASE probe; USE probe;
        CREATE TABLE t (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(64), KEY (name)) ENGINE=InnoDB;
        INSERT INTO t (name) SELECT CONCAT('row', seq) FROM seq_1_to_10000;
        BEGIN; DELETE FROM t; ROLLBACK;
        SELECT COUNT(*), (SELECT id FROM t WHERE name='row4242') FROM t;"`);
      assert(out === "10000\t4242", out);
      return out;
    });
    await step("PHP-style TCP login on 127.0.0.1", () => g.sh(`mariadb -e "CREATE USER 'm2'@'127.0.0.1' IDENTIFIED BY 'probe'; GRANT ALL ON probe.* TO 'm2'@'127.0.0.1'"
      mariadb -h 127.0.0.1 -um2 -pprobe -N -e 'SELECT VERSION()' probe`));
    await step("rows survive a guest reboot", async () => {
      await g.sh("mariadb-admin shutdown; while pgrep -x mariadbd >/dev/null; do sleep 1; done");
      await g.shutdown();
      g = await boot({ disk });
      await g.sh(START);
      const out = await g.sh("mariadb -N -e 'SELECT COUNT(*) FROM probe.t; CHECK TABLE probe.t'");
      assert(out.startsWith("10000") && out.endsWith("OK"), out);
      return out;
    });
  },
} satisfies Probe;

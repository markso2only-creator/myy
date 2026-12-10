// Проверки сборки: node verify.mjs source|mark|final
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const read = (p) => readFileSync(p, "utf8");
const json = (p) => JSON.parse(read(p).replace(/^\uFEFF/, ""));
const check = (ok, msg) => { if (!ok) { console.error(`ОШИБКА: ${msg}`); process.exit(1); } };

const { version } = json("package.json");
const commit = process.env.PRISM_COMMIT || "";
const run = process.env.PRISM_RUN || "";
const buildId = `${version}+${commit.slice(0, 12)}.${run}`;
const MARK = join(process.env.RUNNER_TEMP || ".", "prism-build-start");
const mode = process.argv[2];

if (mode === "source") {
  const head = execSync("git rev-parse HEAD").toString().trim();
  check(commit && head === commit, `извлечён коммит ${head}, ожидался ${commit}`);
  const files = execSync("git ls-files", { maxBuffer: 1 << 26 }).toString().split("\n");
  const confs = files.filter((f) => /(^|\/)tauri(\.\w+)?\.conf\.json5?$/.test(f));
  check(confs.join() === "src-tauri/tauri.conf.json", `лишние или вложенные копии проекта: ${confs.join(", ")}`);
  const zips = files.filter((f) => /\.zip$/i.test(f));
  check(!zips.length, `в репозитории лежит архив (его надо распаковать, а не загружать): ${zips.join(", ")}`);
  check(json("src-tauri/tauri.conf.json").version === "../package.json", "tauri.conf.json должен брать версию из ../package.json");
  const cargo = read("src-tauri/Cargo.toml").match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  check(cargo === version, `Cargo.toml=${cargo}, package.json=${version} (python setver.py <N> .)`);
  const lock = json("package-lock.json");
  check(lock.version === version && lock.packages?.[""]?.version === version, `package-lock.json=${lock.version}/${lock.packages?.[""]?.version}, package.json=${version}`);
  const expected = (process.env.EXPECTED_VERSION || "").trim().replace(/^v/, "");
  check(!expected || version === expected || version === `${expected}.0.0`, `в коде версия ${version}, ожидалась ${expected}`);
  console.log(`OK: ${buildId}`);
} else if (mode === "mark") {
  writeFileSync(MARK, buildId);
} else if (mode === "final") {
  const start = statSync(MARK).mtimeMs;
  const fresh = (p) => check(statSync(p).mtimeMs >= start, `${p} создан до начала этой сборки`);
  const same = (info, what) => check(
    info?.version === version && info?.commit === commit && info?.run === run && info?.buildId === buildId,
    `${what}: ${JSON.stringify(info)} не соответствует ${buildId}`,
  );
  fresh("dist/build-info.json");
  same(json("dist/build-info.json"), "dist");
  for (const kind of ["nsis", "msi"]) {
    const r = json(join(process.env.RUNNER_TEMP, `report-${kind}.json`));
    same(r.backend, `${kind}: Rust в установленном exe`);
    same(r.frontend, `${kind}: фронтенд в установленном exe`);
  }
  mkdirSync("out");
  const installers = {};
  for (const [kind, ext] of [["nsis", ".exe"], ["msi", ".msi"]]) {
    const dir = `src-tauri/target/release/bundle/${kind}`;
    const found = readdirSync(dir).filter((f) => f.endsWith(ext));
    check(found.length === 1 && found[0].includes(version), `${dir}: ожидался один установщик ${version}, найдено: ${found}`);
    const src = join(dir, found[0]);
    fresh(src);
    copyFileSync(src, join("out", basename(src)));
    installers[found[0]] = createHash("sha256").update(readFileSync(src)).digest("hex");
  }
  writeFileSync("out/build-info.json", JSON.stringify({ version, commit, run, buildId, installers }, null, 2));
  console.log(`OK: проверены установщики ${buildId}`);
} else {
  check(false, "режим: source | mark | final");
}

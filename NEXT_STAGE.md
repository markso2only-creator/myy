# NEXT_STAGE
Последний завершённый этап: PRISM v20 (возврат оригинальной сферы).
Версии: `python3 tools/setver.py <N> .` меняет package.json, tauri.conf.json, Cargo.toml (N → N.0.0).
Проверка: `npm run build` (TypeScript + vite), `npm test`, `cargo test --lib --manifest-path src-tauri/Cargo.toml`.
Ограничение среды, в которой сделан v20: не было сети (npm/crates.io), поэтому vite- и cargo-сборка НЕ выполнялась; Rust проверен только `rustfmt` (синтаксис) и ревью, TypeScript — только синтаксис (`tsc`), юнит-тесты `tests/*.test.ts` (13) проходят.

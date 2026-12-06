# NEXT_STAGE
Последний завершённый этап: PRISM v17 (Voice Mode).
Следующий: v18 Vision → v19 Desktop Agent → v20 Liquid Glass 2.0 + Performance → PRISM_v20_FINAL.zip.
Версии: `python3 tools/setver.py <N> .` меняет package.json, tauri.conf.json, Cargo.toml (N=16..20 → N.0.0).
Проверка: TypeScript (`npm run build`), `npm test` (tsx --test tests/*.test.ts), `cargo test --lib --manifest-path src-tauri/Cargo.toml`.
Ограничение окружения разработки: не было сети (npm/crates.io), поэтому vite/cargo-сборка здесь НЕ выполнялась; Rust проверен только ревью.

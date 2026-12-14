# AGENTS.md - Coding Guidelines for tiny-oss

tiny-oss is a tiny object storage SDK focused on uploading, with a functional API: every operation is a standalone function taking the client options as the first argument. Built-in entries: Aliyun OSS (default `tiny-oss`), Tencent Cloud COS, Huawei Cloud OBS, Volcano Engine TOS, AWS S3 (plus S3-compatible stores), Azure Blob Storage. Runs in browsers (XHR by default), Node.js/Service Workers (fetch transport) and WeChat mini programs (wx transport).

## Architecture

- Every operation is a factory over a `Protocol` (`src/protocol.ts`). `src/ops/` holds one file per operation (`createPut`, `createMultipartUpload`, …); each entry (`src/index.ts`, `src/cos|obs|tos|aws|azure/index.ts`) binds a provider's protocol and exports the operations.
- Network layer is injectable: `src/transport.ts` (XHR default) + `src/transports/` (fetch, wx).
- Public types live in `src/types.ts` as top-level named exports (`Options`, `BlobLike`, `PutOptions`, `SignatureUrlOptions`, …); entries also export `setTransport`, `getTransport`, `bindOptions` and all those types by name.
- `putSymlink` is exported by the OSS and TOS entries; the Azure entry omits `abortMultipartUpload`/`listParts`/`listUploads`/`uploadPartCopy`.

## Hard constraints

- Each signer must stay byte-identical to its official SDK — the oracle tests (`test/cos|obs|aws-signature.spec.ts`, `npm run test:azure-oracle`) pin them. Never change a signer without those passing.
- Entries must stay self-contained: keep provider-specific code in its own directory; shared modules must not reference unused signers (tree shaking depends on it).

## Quick notes

- Commands live in `package.json`; formatting/lint are handled by `.editorconfig` and `.oxlintrc.json`.
- Integration specs (`test/*-integration.spec.ts`) need `npm run serve` first (Hono server on :8080, credentials from `.env`); signature/unit specs don't.
- Input data is `Blob | ArrayBuffer | Uint8Array | string`; mini programs pass `ArrayBuffer`.

## Commit messages

Conventional commits, and the type drives the user-facing `CHANGELOG.md`
(`changelogen`), so it must describe what a **package consumer** can observe:

- `feat` / `fix` / `perf` — reaches users; only for changes to the published
  package's behaviour.
- `docs` — user-facing documentation (`README.md`, `UPGRADING.md`).
- `chore(<area>)` — repository maintenance no consumer sees: CI workflows,
  the norms layer (this file, `docs/norms/`), tooling. Name the area:
  `chore(ci)`, `chore(norms)`.

Never use `fix` or `refactor` for maintenance work. Both are rendered in the
CHANGELOG — `refactor` additionally carries a patch semver — so internal
iteration would read to a user as a change to the package.

## References

- Usage and per-provider options: `README.md`; building a custom provider: README "Extension" section and `src/provider.ts`.
- Domain docs: `docs/norms/domain.md` (CONTEXT/ADR consumption, glossary usage).

## Operations

- Issue tracker: GitHub, via the `gh` CLI. See `docs/norms/issue-tracker.md`.
- Release: `pnpm release`, then `pnpm build && pnpm publish`. See
  `docs/norms/release.md`.
- Norms layer changes (this file, `docs/norms/*`) are proposals: open a PR,
  never merge your own change.

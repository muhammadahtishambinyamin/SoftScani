---
name: softscani-templates-security
description: Blueprint for reusing SoftScani's Microsoft Dynamics 365 layout templates, FontAwesome icons, AES-GCM encrypted API requests, encrypted Vendor/Admin navigation routes, strict fail-fast error handling, and humanized code standards across frontend/ and backend/.
---

# SoftScani Frontend & Backend Development Guide

## When Implementing Any New Module or Screen
1. **Wrap & Layout:** Render inside `DynamicsShellTemplate` with `CommandBarTemplate` for page actions (`Approve`, `New Voucher`, `Refresh`, `Export`).
2. **Tables & Queues:** Use `DataGridTemplate` so column alignment, borders, loading skeletons, and empty states remain uniform across Kiosk, Vendor, and Admin views.
3. **Icons:** Import crisp solid/regular icons from `@fortawesome/free-solid-svg-icons` / `@fortawesome/free-regular-svg-icons` and render via `<FontAwesomeIcon icon={...} />`.
4. **Encrypted Navigation:** Register new Vendor or Admin sub-views in `frontend/src/lib/encryptedRouter.ts` with a deterministic module key (`QUEUE_MONITOR`, `VOUCHER_ENTRY`, `PLATFORM_RECEIVING`, etc.) so sidebar links generate opaque tokens rather than guessable plain paths.
5. **Encrypted API Calls:** Call backend endpoints via `apiClient` (`frontend/src/lib/apiClient.ts`), which automatically wraps the JSON body in an AES-256-GCM encrypted envelope (`{ iv, ciphertext, ts }`) decrypted by `backend/src/middleware/decryptPayload.ts`.
6. **Strict Fail-Fast (No Fallbacks):** Never catch errors quietly, return fallback/mock arrays, or obscure runtime failures. If an operation fails, immediately throw and surface an explicit `ErrorAlertBanner` or `ErrorBoundary` with diagnostic codes.
7. **Humanized & Optimized Code:** Keep functions shallow, readable, and idiomatic. Avoid unnecessary factory patterns or artificial abstractions, keep state local, and stream binary data (PDF bytes) directly in memory for smooth execution.
8. **Errors First Backend:** Ensure all backend routes throw typed `AppError` instances forwarded to `backend/src/middleware/errorHandler.ts`, returning standard `{ ok: false, code, message }` responses.
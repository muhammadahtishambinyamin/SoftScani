# SoftScani Engineering & UI Architecture Rules

## 1. Visual Design System — Microsoft Dynamics 365 / Fluent ERP Standard (0% "Vibe Coding")

* **Palette & Surfaces:** Canvas `#FAF9F8`, Elevated Card `#FFFFFF`, Shell Rail `#F3F2F1`, Hairline Border `#EDEBE9` / `#D2D0CE`, Primary Action `#0078D4` (Hover `#106EBE`), Text `#323130` (Secondary `#605E5C`), Success `#107C10`, Warning `#D83B01`, Danger `#A4262C`.
* **Geometry & Density:** Sharp `2px–4px` border radius, `1px` crisp borders instead of heavy drop-shadows, `48px` top app header, `240px` collapsible left navigation rail, `44px` sticky CommandBar toolbar.
* **Forbidden Visual Patterns:** No neon gradients, no glassmorphism blur cards, no floating blobs, no emojis in UI buttons/headers, no gratuitous animations.
* **Icons:** Use **FontAwesome** (`@fortawesome/react-fontawesome`) exclusively across all navigation items, command bar actions, tables, and alerts.
* **100% Responsive:** Mobile-first (`360px+`) for Customer Kiosk; fluid collapsible rail + responsive scrollable DataGrid for Vendor & Admin portals.

## 2. Mandatory Component & Template Reuse

* Never duplicate layout chrome, tables, command bars, or error banners across pages.
* Reuse shared templates in `frontend/src/components/templates/`:
* `DynamicsShellTemplate` (Header + Collapsible Left Nav + Main Canvas)
* `CommandBarTemplate` (Action toolbar)
* `DataGridTemplate` (Consistent sortable/scrollable table with loading & empty states)
* `ErrorBoundary` & `ErrorAlertBanner` (Global crash guard + structured API/validation error banner)



## 3. Humanized, Direct & Optimized Code Standard

* **Human-Readable Engineering:** Write clean, idiomatic TypeScript and C# code structured as an experienced software engineer would write—clear variable naming, self-documenting logic, and flat function signatures.
* **Shallow Hierarchy & Zero Over-Abstraction:** Avoid deep factory layers, redundant helper abstractions, or artificial boilerplate. Keep state local and async operations linear and easy to trace.
* **Smooth Execution & Performance:** Optimize rendering pipelines (use `React.memo` or `useCallback` strictly where high re-render bottlenecks exist), stream heavy binary data (PDF bytes) directly in memory, and prevent unthrottled polling loops.

## 4. Security, Request Encryption & Encrypted Navigation Routes

* **API Payload Encryption:** All sensitive requests from `frontend/` to `backend/` MUST use `encryptRequestEnvelope()` (`AES-256-GCM`) and pass through backend `decryptPayloadMiddleware`.
* **Encrypted Navigation Bar Routes:** All Vendor (`/v/:token`) and Super-Admin (`/a/:token`) routes MUST use encrypted/opaque route tokens resolved through `encryptedRouter.ts` and guarded by `tb_system_modules` permissions—never expose plain guessable admin/accounting paths in the browser URL bar.
* **Customer QR Entry:** Counter QR codes printed from the Vendor Portal MUST use an encrypted/opaque shop token (e.g., `https://<domain>/?q=<encrypted_token>`) so no raw `shop_id` or `shop_code` is exposed to customers; protect customer tracking with `customer_tracking_secret`.

## 5. Strict Fail-Fast Policy & Zero Logic Fallbacks

* **No Hidden Errors or Logic Masking:** Under **NO** circumstances should an error be swallowed, hidden, or replaced with silent fallback data (e.g., returning empty mock arrays or default fallback values when an API or DB operation fails).
* **Explicit Error Visibility:** If an expected or unexpected failure occurs, the application must immediately throw and render an explicit error state (`ErrorAlertBanner` or `ErrorBoundary`). If the exact cause is unknown, display an explicit **"Unexpected Error Occurred"** banner alongside diagnostic error codes.
* **No Silent Try-Catch Blocks:** Empty `catch` blocks or suppressed promises are strictly prohibited. All `catch` blocks must log the execution failure and propagate the exception directly to the UI error handler or Express `next(err)` middleware.

## 6. Mandatory Error Handling & API Error Format

* Every page component and root layout MUST be wrapped inside a top-level `ErrorBoundary`.
* Every asynchronous request MUST explicitly handle rejection states and pass error objects to `ErrorAlertBanner`.
* Backend endpoints MUST format all error responses consistently through the global `errorHandler`:
```json
{
  "ok": false,
  "code": "ERR_PRINTER_OFFLINE",
  "message": "An unexpected error occurred while communicating with the spooler."
}

```
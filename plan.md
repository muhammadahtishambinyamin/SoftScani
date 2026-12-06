# SoftScani — Master Implementation Plan (`plan.md`)

> **Source Basis:** Synthesized completely from [details.md](./details.md).  
> **Purpose:** Complete technical blueprint and step-by-step execution roadmap for building **SoftScani** — a zero-cost/free-tier-capable, high-speed, privacy-first, QR-driven self-service printing platform with a Customer Mobile Web Kiosk, Vendor Web Dashboard, Super-Admin & Subscription Portal, and a C# (.NET 8) Windows Desktop Print Agent with Multi-Printer Priority Routing.

---

## 1. Executive Summary & Core Vision

SoftScani converts any print shop's existing Windows PC/laptop and connected physical printer(s) into an automated, contactless self-service printing station—eliminating the slow, insecure, error-prone **"WhatsApp + Manual Cash"** workflow.

### Core Value Propositions
1. **Zero App Install & Zero Personal Data Exchange:** Customers scan a counter QR code with their native camera to open a mobile web kiosk tied to that specific shop—no sign-up, no WhatsApp number exchange.
2. **Client-Side Document Scanner & PDF Builder:** Customers capture photos or upload files, crop borders, rotate, delete/reorder pages, and apply scan-enhancing filters (Grayscale, High-Contrast B&W, Brightness/Gamma) entirely in their browser before compiling a clean PDF.
3. **Instant Automated Billing:** Page counts, color vs. B&W pages, paper size, duplex mode, and copy counts are computed automatically against the vendor's rate card—eliminating manual counting errors.
4. **Guaranteed Privacy (Ephemeral Storage & Zero-Disk Printing):** Files live in encrypted/private cloud storage only until printed (or max 15 minutes if abandoned), and the Windows Print Agent processes approved jobs in RAM / ephemeral buffers with immediate purge upon spool confirmation.
5. **Sub-Second Counter Turnaround & Multi-Printer Failover:** Cash verification takes one click on the Vendor Dashboard (`2 minutes → 2 seconds`), while the Windows Agent routes approved jobs across multiple connected printers by capability, priority rank, and live Windows Spooler health.
6. **Platform Monetization & Analytics:** Full vendor membership/subscription tracking (with automated service lock on expiry), daily/weekly/monthly revenue ledgers (Cash vs. Online), and Super-Admin GMV/MRR and settlement dashboards.

---

## 2. System Architecture & Technology Stack

### 2.1 High-Level System Topology

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                              CLIENT LAYER (Netlify Static SPA)                           │
│                                                                                          │
│  [ Customer Mobile Web Kiosk ]     [ Vendor Web Dashboard ]     [ Super-Admin Portal ]   │
│   • QR Entry (?shopId=...)          • Live FIFO Job Queue        • Shop Onboarding & Keys  │
│   • Camera / File Upload            • 1-Tap Cash Approve/Reject  • Subscription / Lock   │
│   • Cropper.js & Canvas Filters     • Connected Printer Status   • GMV, MRR & Payouts    │
│   • pdf-lib Assembly & Quote        • Daily/Weekly/Monthly Stats • Commission Tracking   │
│   • Live Realtime Job Tracker                                                            │
└───────────────┬──────────────────────────────┬─────────────────────────────┬─────────────┘
                │                              │                             │
                ▼                              ▼                             ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                        CLOUD & SECURITY LAYER (Supabase + Optional Render API)           │
│                                                                                          │
│  [ Supabase PostgreSQL ]          [ Supabase Storage ]          [ Edge / Express API ]   │
│   • shops, jobs, subscriptions     • ephemeral-print-jobs        • Shop Secret Auth      │
│   • analytics_daily, shop_printers   (Private bucket, Signed     • Atomic Lock Endpoint  │
│   • Realtime CDC (jobs updates)       URLs, 15-min TTL purge)    • Payment Webhooks      │
│   • RLS Policies & pg_cron                                       • Subscription Guard    │
└──────────────────────────────────────────────┬───────────────────────────────────────────┘
                                               │
                                  Realtime CDC / WebSocket Event
                                   + Short-Lived Signed PDF URL
                                               ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                     LOCAL SHOP HARDWARE LAYER (Windows Counter PC)                       │
│                                                                                          │
│  [ C# .NET 8 Windows Desktop Print Agent (Single-File .exe Tray App) ]                   │
│   • Authenticates via Shop ID + Secret Key                                               │
│   • Auto-discovers Windows OS Printers (WMI Win32_Printer / System.Printing)             │
│   • High-Priority Single-Stream Download on APPROVED status (into RAM MemoryStream)      │
│   • Multi-Printer Routing Engine (Capabilities → Priority Rank → Spooler Health)         │
│   • Silent Hardware Printing (WinSpool / Pdfium / SumatraPDF fallback)                   │
│   • Sends PRINT_SUCCESS ACK → Triggers Immediate Cloud Storage & Memory Purge            │
└──────────────┬───────────────────────────────────┬───────────────────────────────────────┘
               │ (USB / Local Network)             │ (USB / Local Network)
               ▼                                   ▼
     [ Priority 1 Printer ]              [ Priority 2 / Color Printer ]
      (e.g., HP LaserJet B&W)             (e.g., Backup B&W / Epson Color)
```

### 2.2 Target Technology Stack & Free-Tier Mitigations

| Layer | Technology | Hosting / Runtime | Free-Tier Constraints & Built-In Mitigations |
| :--- | :--- | :--- | :--- |
| **Frontend Web Apps** | React + TypeScript + Vite + Tailwind CSS, `cropperjs`, `pdf-lib`, `pdfjs-dist`, `@supabase/supabase-js` | **Netlify** (~15 GB bandwidth/mo free) | Client-side image compression & canvas PDF generation keeps payloads small (typically 0.5–3 MB) and avoids server CPU limits. |
| **Database, Auth, Storage & Realtime** | PostgreSQL, Supabase Auth, Supabase Storage (`ephemeral-print-jobs`), Supabase Realtime CDC, `pg_cron` | **Supabase Free Tier** (500 MB DB, 1 GB Storage, 50k MAU) | **7-day pause mitigation:** Active shop heartbeats/cron keep DB awake.<br>**1 GB storage limit:** Immediate post-print deletion + 15-min TTL auto-purge cron ensures files exist only briefly. |
| **Privileged Backend / Webhooks** | Supabase Edge Functions (Deno) **or** Node.js + Express + Socket.io | **Supabase Edge** (no cold sleep) **or** **Render Free** (750 hrs/mo) | **If Render is used:** Add `GET /api/health` endpoint pinged every 10–12 minutes via UptimeRobot / Cron-Job.org to prevent 15-min inactivity spin-down. |
| **Desktop Print Agent** | **C# / .NET 8** (WPF or WinForms System Tray App), `System.Printing`, `System.Management` (WMI), WebSocket/Supabase Realtime client | **Vendor Windows PC** (`win-x64` single-file self-contained `.exe`) | Zero extra runtime installs needed on shopkeeper PC; <20 MB RAM footprint; <0.2s startup; native Windows Spooler API access. |

### 2.3 Bandwidth & Latency Strategy (Critical Design Decision)

Per the architectural evaluation in `details.md`, the system explicitly **rejects pre-downloading all unapproved files in parallel** (which wastes bandwidth on ~30–40% abandoned sessions, creates TCP contention, exposes local disks to unverified files, and risks data loss on crash). Instead, SoftScani implements:

1. **Metadata-Only Pre-Stream:** On customer upload, only a ~1 KB JSON metadata payload (`job_id`, `token_number`, `total_pages`, `color_pages`, `is_color`, `is_duplex`, `paper_size`, `total_price`) is pushed via Realtime to the Vendor Dashboard.
2. **On-Approval High-Priority Single-Stream Download:** Only when a job transitions to `APPROVED` (cash approved by vendor or online payment webhook confirmed) does the Windows Agent open a dedicated full-bandwidth download stream using a short-lived Signed URL (~400 ms for a 3 MB PDF on standard broadband).
3. **In-Memory Spooling (`MemoryStream`):** PDF bytes stream into RAM (`MemoryStream`) and dispatch directly to the printer spooler without retaining customer files on disk.
4. **Dual-Phase Safe Purge:**
   - The cloud file remains safely in Supabase Storage until the physical printer spooler confirms `COMPLETED` (prevents data loss on paper jam or PC crash).
   - Upon completion ACK, cloud storage is purged immediately; abandoned `PENDING_APPROVAL` jobs are auto-expired and purged after 15 minutes.

---

## 3. Core Workflows & State Machine

### 3.1 Strict Atomic Job State Machine

```text
  [ Customer Uploads PDF ]
             │
             ▼
    ( PENDING_APPROVAL ) ──[ >15 min unapproved TTL ]──► ( EXPIRED ) ──► [ Storage Purge ]
             │
             ├──[ Vendor Rejects / Cancels ]───────────► ( FAILED )  ──► [ Storage Purge ]
             │
   [ Vendor Approves Cash OR Gateway Webhook Verified ]
             │  (Atomic DB Guard: WHERE status = 'PENDING_APPROVAL')
             ▼
       ( APPROVED )
             │
   [ Windows Agent Claims Job ]
             │  (Atomic DB Guard: WHERE status = 'APPROVED')
             ▼
       ( PRINTING ) ──[ Hardware / Spooler Error ]─────► ( FAILED )  ──► [ Alert Vendor + Purge/Retry ]
             │
   [ Physical Printer Spool ACK ]
             │
             ▼
       ( COMPLETED ) ──► [ Instant Cloud Storage & RAM Purge + Write Analytics Ledger ]
```

### 3.2 Multi-User Queue & Job Identification Modes (Paper Efficiency)
When 10+ customers submit documents simultaneously with varying page counts, SoftScani prevents mix-ups via strict FIFO Token IDs (`#101`, `#102`, …) and supports three vendor-configurable identification modes:
1. **Default Mode — Digital Queue & Screen Matching (`0` extra pages):** Vendor matches physical tray order against the live sequential FIFO list (`Token #104 — 15 pages — Color`) on the dashboard.
2. **Header Stamp Mode (`0` extra pages):** Optional non-intrusive metadata line stamped in the bottom margin of Page 15 (`SoftScani Job #104 | Pages: 15`) prior to spooling.
3. **Optional Banner Separator Slip (`1` page/job, vendor toggle):** Disabled by default; vendor can toggle ON during university exam rushes or large 50+ page orders.

---

## 4. Detailed Module Specifications ("What to Build")

This master plan covers all 8 specification modules defined in `details.md`:

### Module 1: System Overview, Actors & Data Contracts (`MODULE_01_SYSTEM_OVERVIEW_AND_ARCHITECTURE.md`)
- **Actors:**
  - **Customer (Unauthenticated Mobile User):** Scans shop QR, edits/scans documents, previews price, submits job, monitors live token progress.
  - **Vendor (Authenticated Shopkeeper):** Monitors live queue, verifies cash (1-tap Approve/Reject), configures printers/priorities & rate card, tracks daily/weekly/monthly shifts, manages subscription.
  - **Super-Admin (Platform Owner):** Onboards shops, issues license/secret keys, manages plans & manual/automated renewals, monitors network GMV, MRR, and online payout settlements.
  - **Windows Desktop Agent (Automated Background Service):** Pairs via `shop_id` + `secret_key`, syncs local printer inventory & health, downloads approved jobs, executes smart routing + silent printing, sends telemetry & completion ACKs.
- **Data Contracts:** Standardized JSON payloads for job creation, Realtime CDC events, agent printer heartbeat, job claim/ACK, and payment webhooks.

### Module 2: Supabase Database, RLS & Ephemeral Storage (`MODULE_02_SUPABASE_DATABASE_AND_STORAGE_SPEC.md`)
- **PostgreSQL Enum Types:**
  - `job_status`: `PENDING_APPROVAL`, `APPROVED`, `PRINTING`, `COMPLETED`, `FAILED`, `EXPIRED`
  - `membership_tier`: `FREE_TRIAL`, `BASIC_MONTHLY`, `PRO_UNLIMITED`, `COMMISSION_PERCENTAGE`
  - `subscription_status`: `ACTIVE`, `GRACE_PERIOD`, `SUSPENDED`, `EXPIRED`
  - `payment_method`: `CASH`, `JAZZCASH`, `EASYPAISA`, `CARD`
- **Core Tables:**
  1. `shops`: `id` (UUID PK), `owner_user_id` (FK to `auth.users`), `name`, `slug`, `secret_key_hash` / `secret_key`, `tier`, `per_page_bw`, `per_page_color`, `duplex_discount_or_rate`, `commission_rate`, `job_id_mode` (`SCREEN_ONLY | HEADER_STAMP | BANNER_SLIP`), `is_active`, `created_at`.
  2. `jobs`: `id` (UUID PK), `token_number` (`INT GENERATED ALWAYS AS IDENTITY`, or per-shop daily sequence), `shop_id` (FK), `customer_label` (optional nickname/ref), `file_path`, `total_pages`, `color_pages`, `bw_pages`, `copies`, `is_color`, `is_duplex`, `paper_size`, `gross_total`, `platform_commission`, `vendor_net`, `payment_method`, `payment_status`, `status` (`job_status`), `assigned_printer`, `failure_reason`, `created_at`, `approved_at`, `completed_at`.
  3. `subscriptions`: `id` (UUID PK), `shop_id` (FK), `tier`, `plan_name`, `monthly_page_limit`, `pages_used_this_cycle`, `monthly_fee`, `start_date`, `end_date`, `grace_until`, `status` (`subscription_status`), `updated_at`.
  4. `subscription_invoices`: `id` (UUID PK), `subscription_id` (FK), `shop_id` (FK), `amount_paid`, `payment_ref`, `paid_at`, `period_start`, `period_end`, `receipt_url`.
  5. `shop_printers`: `id` (UUID PK), `shop_id` (FK), `system_name`, `display_name`, `priority`, `is_color`, `supported_paper_sizes` (JSONB/array), `supports_duplex`, `is_enabled`, `spooler_status`, `jobs_in_queue`, `last_heartbeat_at`.
  6. `analytics_daily`: `id` (UUID PK), `shop_id` (FK), `date` (DATE, unique `(shop_id, date)`), `total_jobs`, `total_pages_bw`, `total_pages_color`, `cash_revenue`, `online_revenue`, `gross_revenue`, `platform_commission`, `vendor_net_earnings`, `hourly_distribution` (JSONB).
- **Atomic SQL RPC Functions & Triggers:**
  - `approve_print_job(job_id, shop_id)` — Atomic `UPDATE ... WHERE status = 'PENDING_APPROVAL'` returning updated row or raising conflict.
  - `claim_print_job(job_id, shop_id)` — Atomic `UPDATE ... WHERE status = 'APPROVED'` transitioning to `'PRINTING'` so duplicate agent instances never double-print.
  - `complete_print_job(job_id, assigned_printer)` — Marks `COMPLETED`, writes/upserts `analytics_daily`, increments `pages_used_this_cycle`, and triggers file purge.
  - `cleanup_stale_print_jobs()` — Scheduled every 5–15 minutes via `pg_cron` (or Edge cron) to expire `PENDING_APPROVAL` older than 15 minutes and remove storage objects for `COMPLETED | FAILED | EXPIRED` jobs.
- **Storage Bucket (`ephemeral-print-jobs`):**
  - Strictly **Private** bucket; uploads via signed upload URLs or tightly scoped storage policy; downloads strictly via short-lived (60s) Signed URLs issued only to authenticated Vendor/Agent for `APPROVED`/`PRINTING` jobs.

### Module 3: Customer Mobile Web Kiosk (`MODULE_03_CUSTOMER_MOBILE_WEB_KIOSK_SPEC.md`)
- **QR Entry & Subscription Gate:**
  - URL pattern: `https://<domain>/?shopId=<UUID>` (or `/kiosk/:shopSlug`).
  - Fetches shop public profile + rate card + subscription lock check. If expired/suspended, cleanly displays *"Service Temporarily Unavailable — Please contact shop counter"* without permitting uploads.
- **Capture & File Ingestion:**
  - Mobile camera capture (`<input accept="image/*" capture="environment">`) and multi-file/document upload (PDF, JPEG, PNG; optional DOCX conversion support or clear PDF/image conversion guidance).
- **Client-Side Document Studio (`<canvas>` + `Cropper.js` + `pdfjs-dist` + `pdf-lib`):**
  - **Interactive Crop & Perspective/Edge Trim:** Drag corners/bounds via `Cropper.js` to cut out desk backgrounds.
  - **Page Management:** Rotate (`90° / 180° / 270°`), delete unwanted/blank pages, reorder pages before compilation.
  - **Scan-Quality Filters:** `Original`, `Grayscale`, `High-Contrast B&W` (sharpened text + bright white background to save toner), `Brightness / Gamma` slider.
  - **PDF Validation & Assembly:** Compresses canvas snapshots (JPEG 0.85 quality at print-appropriate DPI) and compiles all pages into a single validated PDF binary via `pdf-lib`. Existing PDFs are inspected via `pdfjs-dist` / `pdf-lib` to extract exact page count and detect color vs. grayscale pages (or allow per-page color selection).
- **Dynamic Quote & Print Options:**
  - Select Paper Size (`A4`, `Letter`, `Legal`, `Photo`), Color vs. B&W, Single vs. Double-sided (Duplex), and Copies.
  - Live price breakdown computed from the shop's rate card (server re-verifies before finalizing).
- **Payment Choice & Live Token Tracker:**
  - **Cash at Counter** (default MVP) + pluggable **Online Wallet (JazzCash / EasyPaisa / Card)** checkout button.
  - Displays prominent **Token Number (e.g., `#104`)** and subscribes to Supabase Realtime for that `job_id`:
    `Uploading → Pending Cash Verification → Approved & Queued → Printing → Completed (Ready for Pickup)`.

### Module 4: Vendor Web Dashboard (`MODULE_04_VENDOR_WEB_DASHBOARD_SPEC.md`)
- **Authentication & Shop Profile:**
  - Supabase Auth login (Email/Password) scoped strictly by `owner_user_id` via RLS.
  - Displays Shop QR Code (downloadable/printable counter poster), Rate Card editor (B&W rate, Color rate, supported paper sizes), and Job Identification Mode toggle (`Screen Matching`, `Header Stamp`, `Banner Slip`).
- **Real-Time FIFO Order Queue:**
  - Subscribes to Supabase Realtime `postgres_changes` filtered by `shop_id`.
  - Plays distinct audio chime on new `PENDING_APPROVAL` arrivals.
  - Shows Token #, Optional Name/ID, Page Count (B&W vs. Color breakdown), Paper Size, Duplex, Copies, Calculated Price, Payment Type, and Age Timer (countdown before 15-min auto-expiry).
- **One-Tap Counter Actions:**
  - **Approve & Print:** Calls atomic approval (`PENDING_APPROVAL → APPROVED`), instantly signaling the Windows Agent. Button disables/locks immediately to prevent double-clicks.
  - **Reject / Cancel:** Transitions to `FAILED`, notifies customer phone screen, and immediately purges cloud storage.
- **Active Printer Status & Priority Panel:**
  - Displays all printers synced from the shop's Windows Agent (`Online / Ready`, `Printing`, `Offline / Paper Jam`, `Queue Depth`), plus drag/arrow controls to adjust printer Priority (`1, 2, 3...`) and toggle `Enabled/Disabled`.
- **Shift & Financial Analytics:**
  - Today's Shift KPIs: Total Jobs Printed, Cash in Drawer, Digital Payments Collected, Estimated Net Profit.
  - Weekly & Monthly trend charts (Revenue, B&W vs. Color page split, Peak Printing Hours heatmap/bar chart).
  - Subscription Status banner (Active tier, renewal date, pages used, grace/expiry alerts).

### Module 5: Windows Desktop Print Agent (`MODULE_05_WINDOWS_DESKTOP_PRINT_AGENT_SPEC.md`)
- **Packaging & UX:**
  - C# **.NET 8** System Tray Application (`NotifyIcon`) with lightweight configuration window (WPF or WinForms), published as a **single self-contained executable** (`dotnet publish -c Release -r win-x64 --self-contained true /p:PublishSingleFile=true`).
  - Auto-start with Windows option (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`).
- **Authentication & Connectivity:**
  - First-run pairing screen accepts `Shop ID` + `Secret License Key` (saved encrypted locally via Windows DPAPI `ProtectedData`).
  - Connects to Supabase Realtime / WebSocket channel with exponential backoff auto-reconnect and periodic local heartbeat pushing printer status to `shop_printers`.
- **Zero-Disk / Ephemeral Execution Pipeline:**
  1. Receives `APPROVED` job event -> calls `claim_print_job` atomic RPC (`APPROVED → PRINTING`).
  2. Requests short-lived Signed URL and downloads PDF via single dedicated HTTP/2 stream into `MemoryStream`.
  3. Optionally stamps tiny top-margin job header (if vendor enabled `HEADER_STAMP`) or prepends separator slip (if `BANNER_SLIP`).
  4. Selects target printer via **Module 6 Multi-Printer Router**.
  5. Dispatches silent print job directly to Windows Spooler (native `PrintDocument` / `Pdfium` in-memory rendering OR bundled `SumatraPDF.exe -print-to "<PrinterName>" -silent` using a millisecond-lived temp file shredded in `finally` if native rendering is bypassed—details confirmed in Section 8).
  6. Monitors Windows Spooler confirmation -> emits `COMPLETED` ACK (or `FAILED` with spooler error message if offline/jammed) -> wipes `MemoryStream` & triggers immediate Supabase Storage deletion.

### Module 6: Multi-Printer Configuration & Smart Priority Routing Engine (`MODULE_06_MULTI_PRINTER_ROUTING_AND_PRIORITY_ENGINE.md`)
- **Automated Discovery & Configuration (`printers_config.json` + DB sync):**
  - Enumerates all USB and Wi-Fi printers installed in Windows via `LocalPrintServer` / `Win32_Printer`.
  - Stores per-printer capabilities: `name` (OS name), `displayName`, `priority` (`1` = highest), `isColor`, `supportedPaperSizes` (`["A4", "Letter", "Legal", "Photo"]`), `supportsDuplex`, `isEnabled`.
  - Vendor can sort/reorder priority ranks and edit capabilities from the Agent Tray UI or synced Vendor Dashboard.
- **3-Stage Multi-Printer Routing Algorithm (`PrinterRouter.cs`):**
  1. **Stage 1 — Capability Filtering:** Filters `isEnabled == true`, matches `isColor == job.RequiresColor` (preventing color jobs from printing on B&W laser printers and preventing cheap B&W jobs from wasting expensive color inkjet ink unless configured as fallback), verifies `supportedPaperSizes` includes `job.PaperSize`, and checks `!job.RequiresDuplex || printer.SupportsDuplex`.
  2. **Stage 2 — Priority Rank Sorting:** Orders eligible candidates ascending by `Priority` (`1 → 2 → 3`).
  3. **Stage 3 — Real-Time Windows WMI Spooler Health & Queue Check:** Queries `Win32_Printer` (`WorkOffline == false`, `PrinterStatus IN (3 /* Idle */, 4 /* Printing */)`, `JobsInQueue < 5`).
     - If Priority 1 is healthy -> **Dispatch to Priority 1**.
     - If Priority 1 is offline, jammed, out of paper, or overloaded (`>= 5` queued) -> **Automatic Failover to Priority 2**.
     - If all eligible candidates are busy -> Route to top-priority online candidate or flag `FAILED` with clear dashboard alert (`"All matching printers offline or out of paper"`).

### Module 7: Membership, Billing, Revenue Ledger & Super-Admin Portal (`MODULE_07_MEMBERSHIP_BILLING_AND_ANALYTICS_SPEC.md`)
- **Vendor Membership Plans & Lifecycle:**
  - Tiers: `FREE_TRIAL` (e.g., 100 pages/mo), `BASIC_MONTHLY` (capped pages/mo), `PRO_UNLIMITED` (unlimited printing + custom branding/stamps), `COMMISSION_PERCENTAGE` (0 upfront + fixed % per job).
  - Tracks billing window (`start_date` to `end_date`), status (`ACTIVE`, `GRACE_PERIOD` e.g. 3 days past due, `SUSPENDED`, `EXPIRED`), and invoice payment history (`subscription_invoices`).
  - **Automated Service Lock Enforcement:** Backend / RLS / Kiosk initialization checks active subscription status before allowing customer uploads. Expired/suspended shops display maintenance notice and prompt vendor to renew.
- **Immutable Transaction & Commission Ledger:**
  - Every `COMPLETED` job records `gross_total`, `payment_method` (`CASH | JAZZCASH | EASYPAISA | CARD`), `platform_commission`, and `vendor_net`.
  - **Cash flow:** Cash stays in vendor's physical drawer; platform fee (if commission tier) accrues against vendor balance/invoice.
  - **Online flow (future/optional gateway integration):** Gateway webhook validates payment -> auto-approves job (`APPROVED`) -> funds enter Platform Pool -> settled to vendor bank/JazzCash/EasyPaisa on settlement cycle.
- **Super-Admin Dashboard:**
  - Network-wide **GMV** (filterable Today / This Week / This Month / Custom Range), **MRR** from subscriptions, **Top Performing Vendors** leaderboard, **Subscription Expiry & Lock Manager**, and **Settlement & Payout Ledger** (Online Pool owed to vendors vs. Cash collected directly).

### Module 8: Security, Privacy & Edge-Case Resilience (`MODULE_08_SECURITY_PRIVACY_AND_PURGE_POLICIES.md`)
- **Zero-Retention & Data Privacy:**
  - Storage bucket locked down (no public directory listing); Signed URLs expire in 60s; files purged immediately after spooler ACK and hard-expired after 15 minutes.
  - Server-side/Edge verification ensures customers only access their own `job_id` status via secret random UUID/token and cannot browse other customers' files or other shops' queues.
- **Security Hardening:**
  - **Shop Secret Hashing:** Store hashed `secret_key` in DB; Desktop Agent authenticates via TLS and never embeds global Supabase `service_role` keys in client binaries.
  - **Server-Side Price Validation:** Re-compute expected `gross_total` on submission/approval using shop rate card + inspected PDF page metadata so malicious clients cannot tamper with prices.
  - **Malware & Payload Guard:** Client `pdf-lib` reconstruction guarantees valid PDF headers (`%PDF-`) and strips executable scripts/macros; Edge/backend verifies MIME type, magic bytes, and max file size limit (e.g., 25 MB) before issuing upload rights.
  - **Atomic Concurrency Guard:** PostgreSQL row-level conditional updates prevent double-printing or double-charging on rapid clicks.
- **Edge-Case Failure Matrix:**
  - *Shop Internet Drops:* Agent reconnects with exponential backoff and fetches missed `APPROVED` jobs on reconnect.
  - *Printer Offline / Out of Paper:* Failover to Priority 2 printer; if none available, job stays safe in cloud storage, transitions to `FAILED`, and flashes red alert on Vendor Dashboard.
  - *Customer Abandons Without Paying:* 15-min cron sets `EXPIRED` and deletes cloud object automatically.
  - *Corrupted/Malicious Upload:* Rejected client-side during `pdf-lib` assembly and blocked by size/magic-byte check before Storage admission.

---

## 5. Proposed Workspace Structure

```text
SoftScani/
├── details.md                  # Source requirements & architectural discussion
├── plan.md                     # This master design & implementation plan
├── docs/
│   └── modules/                # Detailed standalone specification files (Step 0)
│       ├── MODULE_01_SYSTEM_OVERVIEW_AND_ARCHITECTURE.md
│       ├── MODULE_02_SUPABASE_DATABASE_AND_STORAGE_SPEC.md
│       ├── MODULE_03_CUSTOMER_MOBILE_WEB_KIOSK_SPEC.md
│       ├── MODULE_04_VENDOR_WEB_DASHBOARD_SPEC.md
│       ├── MODULE_05_WINDOWS_DESKTOP_PRINT_AGENT_SPEC.md
│       ├── MODULE_06_MULTI_PRINTER_ROUTING_AND_PRIORITY_ENGINE.md
│       ├── MODULE_07_MEMBERSHIP_BILLING_AND_ANALYTICS_SPEC.md
│       └── MODULE_08_SECURITY_PRIVACY_AND_PURGE_POLICIES.md
├── supabase/
│   ├── migrations/             # Schema, enums, RLS policies, atomic RPCs, pg_cron purge
│   └── functions/              # Edge Functions (submit-job, signed-url, agent-ack, webhooks)
├── web/                        # React + Vite + Tailwind SPA (deployed to Netlify)
│   ├── src/
│   │   ├── pages/kiosk/        # Customer Mobile Scanner, Cropper, Filters, Quote, Tracker
│   │   ├── pages/vendor/       # Live Queue, Approvals, Printer Priorities, Shift Analytics
│   │   ├── pages/admin/        # Super-Admin GMV, MRR, Subscriptions & Payouts
│   │   └── lib/                # pdf-lib builder, canvas filters, pricing engine, Supabase client
│   └── netlify.toml
├── backend/                    # (Optional if Render Express/Socket.io is selected over Edge Functions)
└── agent/                      # C# .NET 8 Solution (Windows Desktop Print Agent)
    └── SoftScani.Agent/
        ├── Services/           # RealtimeListener, PdfStreamDownloader, SilentSpooler, PurgeClient
        ├── Routing/            # PrinterRouter.cs, WmiHealthChecker.cs, PrinterConfigStore.cs
        ├── UI/                 # System Tray Icon, Pairing Window, Printer Priority Manager
        └── printers_config.json
```

---

## 6. Step-by-Step Implementation Plan ("How to Do It")

Execute in strict dependency order so each layer can be tested independently before integration:

### Phase 0: Module Specification Docs & Project Scaffolding
1. Create the 8 standalone `docs/modules/MODULE_01..08_*.md` specification documents (as requested in `details.md` line 1388) so every team member/AI task has an unambiguous contract.
2. Initialize Git-ready workspace structure (`supabase/`, `web/`, `agent/`).

### Phase 1: Database, Storage & Security Core (Supabase)
1. Provision Supabase project and configure `ephemeral-print-jobs` **private** storage bucket.
2. Write and apply SQL migrations for enums, `shops`, `jobs`, `subscriptions`, `subscription_invoices`, `shop_printers`, and `analytics_daily`.
3. Enable Supabase Realtime CDC on `jobs` and `shop_printers`.
4. Implement strict RLS policies (public cannot list jobs/shops; vendors see only their `shop_id`; super-admin role for platform management).
5. Implement atomic SQL RPCs (`approve_print_job`, `claim_print_job`, `complete_print_job`, `fail_print_job`) and `cleanup_stale_print_jobs()` scheduled via `pg_cron` (15-min TTL).

### Phase 2: Privileged API / Edge Layer (Supabase Edge Functions or Render Express)
1. Build endpoints/functions for:
   - **Customer Job Intake:** Validates active vendor subscription (`ACTIVE` or `GRACE_PERIOD`), verifies PDF metadata & re-calculates authoritative price, creates `PENDING_APPROVAL` job, returns short-lived signed upload URL & job tracking token.
   - **Agent Pairing & Signed Download:** Authenticates `Shop ID + Secret Key` (hashed comparison), validates job is in `APPROVED`/`PRINTING`, returns 60s signed download URL.
   - **Print Completion & Immediate Purge:** Marks `COMPLETED`, triggers immediate Storage object deletion, and writes to `analytics_daily`.
   - **Keep-Alive / Health Check:** `GET /api/health` (if using Render free tier) paired with Cron-Job.org 10-min ping.
   - *(Optional Phase 2b)* Online Payment Gateway checkout + webhook verifier (JazzCash/EasyPaisa/Card) calling atomic approval on signature verification.

### Phase 3: Customer Mobile Web Kiosk (`web/src/pages/kiosk/`)
1. Build mobile-first QR landing view (`/?shopId=...`) with shop branding, rate card display, and subscription-lock error screen.
2. Implement Camera & File Upload manager (supports images + existing PDFs, multi-page capture queue).
3. Integrate `Cropper.js` bounding-box editor + 90° rotation + page reorder/delete.
4. Implement HTML5 `<canvas>` scan filters (`Original`, `Grayscale`, `High-Contrast B&W`, `Brightness/Gamma`) with live preview and compressed JPEG export.
5. Build client-side `pdf-lib` compiler + `pdfjs-dist` page/color analyzer to produce a clean, validated PDF binary.
6. Build print configurator (B&W vs. Color, Paper Size, Duplex, Copies) + live dynamic price calculator.
7. Integrate upload to signed URL + submission + live Realtime status tracker displaying prominent **Token #**.

### Phase 4: Vendor Web Dashboard (`web/src/pages/vendor/`)
1. Implement Vendor Login (Supabase Auth) + Shop Onboarding/Settings (Rate Card, Job ID Mode: Screen / Header Stamp / Banner Slip, printable Shop QR Poster generator).
2. Build **Live FIFO Queue Grid** subscribed to Supabase Realtime with Web Audio notification chime on new incoming jobs.
3. Wire **Approve & Print** (atomic state lock) and **Reject** (immediate purge) actions with optimistic disabled state against double-clicks.
4. Build **Connected Printers Panel** displaying live WMI statuses from `shop_printers`, queue depths, offline/jam alerts, and interactive priority ordering (`1, 2, 3...`) + enable/disable switches.
5. Build **Shift & Revenue Analytics** views (Today's Cash vs. Online drawer, Net Earnings, B&W vs. Color page volume, Daily/Weekly/Monthly charts, Peak Hours breakdown, Subscription banner).

### Phase 5: Super-Admin Portal & Subscription Engine (`web/src/pages/admin/`)
1. Build Super-Admin Auth & Guarded Portal.
2. Build Shop & License Manager (create shops, issue/rotate `secret_key`, toggle `is_active`).
3. Build Subscription & Invoice Manager (assign `FREE_TRIAL`, `BASIC_MONTHLY`, `PRO_UNLIMITED`, `COMMISSION_PERCENTAGE`, set billing dates, record payments, enforce/override auto-lock).
4. Build Platform Analytics & Settlement Ledger (Network GMV, Platform MRR, Top Vendors leaderboard, Online Payment Pool owed vs. Cash receipts).

### Phase 6: Windows Desktop Print Agent (`agent/SoftScani.Agent/`)
1. Create C# **.NET 8** WPF/WinForms System Tray project with DPAPI-encrypted local pairing config (`Shop ID`, `Secret Key`).
2. Implement **Windows Printer Discovery** (`System.Printing` + `Win32_Printer` WMI) & local `printers_config.json` persistence synced with `shop_printers`.
3. Implement **Agent Settings UI** allowing vendor to test-print, rank printer priorities (`1, 2, 3...`), tag `Color / B&W`, `Duplex`, and `Paper Sizes`.
4. Implement **Realtime / WebSocket Listener** with exponential backoff auto-reconnect and startup catch-up for any missed `APPROVED` jobs.
5. Implement **PrinterRouter.cs** (3-stage pipeline: Capability Filter → Priority Rank Sort → `Win32_Printer` WMI Health & Queue Depth check with automatic failover).
6. Implement **High-Priority In-Memory Downloader & Silent Spooler** (`MemoryStream`, optional margin header stamp / banner slip injection, silent print dispatch, spool verification, `COMPLETED`/`FAILED` ACK, and immediate RAM/temp wipe).
7. Configure single-file self-contained publish pipeline (`win-x64`) + optional Windows startup toggle.

### Phase 7: End-to-End Integration Testing, Audit & Deployment
1. Execute full verification checklist (Section 7).
2. Deploy `web/` to Netlify (configure SPA redirects & env vars).
3. Configure UptimeRobot / Cron-Job.org if Render API is deployed; verify `pg_cron` 15-min purge job in Supabase.
4. Build and test the signed/standalone `SoftScani.Agent.exe` on a physical Windows machine with multiple printers (or Microsoft Print to PDF + virtual/physical USB printer).

---

## 7. Verification & Acceptance Criteria

| Test Category | Verification Scenario & Expected Outcome |
| :--- | :--- |
| **1. Sub-Second Silent Print** | Customer scans QR, captures/crops photo with High-Contrast B&W filter, submits 1-page job; vendor taps Approve → Windows Agent downloads in <1s and prints silently with zero OS dialogs. |
| **2. Multi-Printer Priority Failover** | Configure Printer A (Priority 1, B&W) and Printer B (Priority 2, B&W). Disconnect/disable Printer A (`WorkOffline = true` or paper out) → approve B&W job → Agent automatically fails over and prints on Printer B. |
| **3. Color & Duplex Isolation** | Submit a Color + Duplex job when Priority 1 is B&W-only → Router bypasses B&W printers and routes exclusively to a capable Color + Duplex printer (or alerts vendor if none exists). |
| **4. Concurrent Queue & Atomic Lock** | 5+ simultaneous uploads assign unique sequential Token IDs (`#101..#105`). Rapid double-clicking "Approve & Print" processes the job exactly once (`409 Conflict` / ignored on second click). |
| **5. Zero-Retention & 15-Min TTL Purge** | Confirm `ephemeral-print-jobs` object is deleted immediately after `COMPLETED` ACK, and no customer PDF files remain on the shop PC. Verify unapproved `PENDING_APPROVAL` job expires and purges after 15 minutes. |
| **6. Subscription Lock Enforcement** | Mark a shop's subscription `EXPIRED` → scanning its QR displays "Service Temporarily Unavailable" and blocks uploads/submissions. |
| **7. Revenue & Ledger Accuracy** | Print a mix of B&W and Color Cash jobs → verify `analytics_daily`, Vendor Today's Shift Cash total, and Super-Admin GMV/Commission match exact ledger sums. |

---

## 8. Key Architecture Choices to Confirm Before Coding

Before starting Phase 0/1 implementation, confirm these 4 practical engineering decisions:

1. **Privileged Cloud Layer (Edge Functions vs. Render Express):**
   - *Recommended:* **Supabase Edge Functions + Supabase Realtime** directly (eliminates Render's 15-min cold-start sleep issue and stays 100% inside Netlify + Supabase), *or* add a **Render Express + Socket.io** server if you want a dedicated Node.js backend for payment webhooks later.
2. **Windows Silent PDF Printing Mechanism:**
   - *Option A (Zero Temp File / Pure RAM):* Bundle `PDFium` (`PdfiumViewer` / `Docnet` + `System.Drawing.Printing`) so the PDF renders straight from `MemoryStream` to the Windows Print Spooler without touching disk at all.
   - *Option B (SumatraPDF CLI):* Bundle `SumatraPDF.exe` inside the single-file `.exe` and write to a random `%TEMP%` path only during `Process.WaitForExit()`, shredding immediately in `finally` (requires ~10 MB extra bundled binary).
3. **Customer File Types in MVP:**
   - *Recommended MVP:* Images (`JPG/PNG/Camera` converted via Canvas + `pdf-lib`) and `PDF` files (parsed client-side via `pdfjs-dist`). Supporting `.docx` cleanly usually requires server-side LibreOffice conversion (heavy for free tiers) or telling users to export as PDF, unless client-side preview rendering is added later.
4. **Web App Packaging:**
   - Single React/Vite monorepo app deployed on **Netlify** with three routes (`/kiosk`, `/vendor`, `/admin`) vs. separate deployments. A single Vite app with code-split routes saves Netlify deploy quotas (~20 deploys/month limit on free tier).

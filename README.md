# EduTrack Portal

> **Live Production App:** [https://edutrack-center.tech](https://edutrack-center.tech) ([Vercel Mirror](https://edutrack-portal-omega.vercel.app))  
> **DEPI — Digital Egypt Pioneers Initiative** · **Track:** Front-End Development  
> Role-scoped educational center management platform uniting **Admin**, **Teacher**, **Student**, and **Parent** workflows on a single real-time PostgreSQL record.

![EduTrack Portal — Project Roadmap](docs/presentation/edutrack-depi-roadmap-slide.png)

---

## Live Deployment & Stack

| Component | Details |
| :--- | :--- |
| **Live Web App (Vercel)** | [https://edutrack-center.tech](https://edutrack-center.tech) · [edutrack-portal-omega.vercel.app](https://edutrack-portal-omega.vercel.app) |
| **Frontend** | React 18, TypeScript, Vite 5, Tailwind CSS, Lucide Icons, Recharts, jsQR, qrcode.react |
| **Backend & Security** | Supabase Auth (GoTrue), PostgreSQL (53 SQL migrations), Row-Level Security (RLS), `SECURITY DEFINER` RPCs, Edge Functions (`invite-teacher`, `invite-portal-user`), Private Storage, Realtime Markers |
| **Testing & Local Demo** | Vitest, Testing Library, PGlite (`npm run demo` one-command local engine), ESLint, TypeScript |

---

## Core Capabilities

- **Strict Role-Scoped Portals (4 Roles)**
  - **Admin Dashboard**: Student/Teacher/Group/Room CRUD, multi-group enrollment & capacity guards, explicit 1-to-1 Teacher/Student linking and **1-parent-per-student** linking, printable QR ID cards, QR scanner, manual roster, CSV export, group transfer/makeup approvals, and session extension alerts.
  - **Teacher Portal**: Assigned groups only, scoped student rosters (no student phone/parent PII leaks), grade & feedback entry (`Internal Only` vs `Visible to Parent`), assignment publishing + grading with concurrency version locks, timed online exam builder, PDF materials, analytics, group chat, and **smart QR session window** (opens 30 min before start, closes 15 min after end, auto-extends on session extension).
  - **Student Portal**: Student badge card, multi-group attendance history (with automatic `Late` detection >10 min & late minutes), grades ledger, assignment calendar (Africa/Cairo) & 48h reminders, text/PDF submissions (`<= 5 MB`), timed online exams with offline-safe auto-save, gamification badges/streaks, and group discussion chat.
  - **Parent Portal**: Disambiguated linked children (`student_code`), attendance status & exact minutes late, grades, strictly SQL-filtered `Visible to Parent` notes, homework progress & 48h due alerts, weekly schedule & live extension notifications, and interactive notification deep-links.
- **Database-First Integrity**: PostgreSQL triggers, row locks (`FOR SHARE` / `FOR UPDATE`), private PDF buckets with short-lived signed URLs, Cairo-anchored time checks, and bilingual **English (LTR) / Arabic (RTL)** UI with Light & Dark themes.

---

## Quick Start (Local Demo — Zero Setup)

Run the full 4-role application locally against an isolated in-memory PGlite database (all 53 SQL migrations applied automatically):

```powershell
npm.cmd ci
npm.cmd run demo
```

*(On macOS / Linux use `npm ci` and `npm run demo`.)*  
Open [http://127.0.0.1:4179](http://127.0.0.1:4179) after `EDUTRACK LOCAL DEMO READY` appears. Demo credentials and the sample student card (`scripts/demo/et-f-101-card.png`) are printed directly in the terminal.

---

## Environment Setup (Supabase)

1. Copy `.env.example` to `.env` and fill in your Supabase project credentials:
   ```env
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-key
   ```
2. Apply migrations in `supabase/migrations/` chronologically (`20261103_edutrack_schema.sql` through `20261202000005_edutrack_teacher_qr_session_window.sql`).
3. Add `<APP_ORIGIN>/reset-password` (for example `https://edutrack-portal-omega.vercel.app/reset-password` and `http://localhost:5173/reset-password`) to **Supabase Authentication → URL Configuration → Redirect URLs**.
4. Deploy with `vercel.json` SPA rewrites routing all paths to `/index.html`.

---

## Automated Verification

```powershell
npm.cmd run lint       # ESLint (--max-warnings 0)
npm.cmd run typecheck  # TypeScript (tsc --noEmit)
npm.cmd test           # Vitest suite across src/__tests__ (65 files / 356 tests)
npm.cmd run build      # Vite production build
```

Docker-based local Supabase integration tests are also available via `supabase start`:
- `npm.cmd run test:recovery:local` — Password recovery end-to-end (GoTrue + Mailpit + Chrome)
- `npm.cmd run test:storage:local` — Private PDF upload, signed download, and access isolation
- `npm.cmd run test:chat:realtime` — Multi-client WebSocket group chat marker sync
- `npm.cmd run test:grading:concurrency` — Native PostgreSQL lock contention (`pg_blocking_pids`)

---

## Project Documentation

- [Integration Contract & Database Specification](docs/INTEGRATION_CONTRACT.md)
- [Handoff & Verification Status](docs/HANDOFF_STATUS.md)
- [Team Test Guide](docs/TEAM_TEST_GUIDE.md)
- [Technical Acceptance Checklist](docs/ACCEPTANCE_CHECKLIST.md)
- [Arabic Presentation Test Plan](docs/PRESENTATION_TEST_PLAN_AR.md)
- [DEPI Roadmap Slide (HTML)](docs/presentation/edutrack-depi-roadmap-slide.html)

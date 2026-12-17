<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Monitoring Dashboard ("Morning brief") — project notes

Read this whole file first, every session. It is the project's memory.
The Next.js block above is auto-maintained by Next — this is **Next 16**, check
`node_modules/next/dist/docs/` before using any Next API you're unsure about.

## What this is

A single-page, desktop-first **CEO morning brief** for Bionda Fonseca (CEO of
CDS — Caribglobal Data Services — and YamaMi marketplace). It pulls signals
from **Freshdesk, ClickUp, LinkedIn and Google Calendar** and answers: what
needs me today, what am I waiting on, how are projects / key clients / content /
support doing, what did I decide, and is everything else fine.

- **Approved design (current): v2** — `design/Bionda_Dashboard_v2.dc.html`
  (readable source; opens in a browser next to `design/support.js`, the design
  tool runtime extracted from the v1 export). v2 = v1 + section 06 "CDS on
  LinkedIn" (+ sections renumbered 07–09, sidebar item, "Start" scrolls to the
  first task card at -110px with a stronger glow). v1 for reference:
  `design/Bionda_Dashboard.html` (bundle) + `design/design-source.html`.
  When in doubt about a value, grep the v2 file.
- **Phase 1 (done):** pixel-match the design at 1440px desktop, using mock data.
- **Phase 2 (done):** responsive — tablet and phone layouts (no design for these; ours).
- **Phase 3 (in progress):** live integrations. **ClickUp is live** (token in
  Vercel). **LinkedIn is built** — waiting for LinkedIn to approve the CDS app's
  Community Management API (Development tier) request; then env vars + Upstash
  + one-time "connect". **Freshdesk (CDS) is built** — goes live once
  `FRESHDESK_DOMAIN` + `FRESHDESK_API_KEY` are set in Vercel. Calendly is live.
  Freshchat (YamaMi support) and CRM (Key clients) are live from 2026-12-11
  (mapped from the real /api/setup/freshworks output; first live run still
  to be checked).
  Content and business pulse have no source yet.
- **No sample data in production.** Since 2026-12-02 the page only shows data
  from connected sources; everything else says "Not connected" (the user's
  choice). The design's sample brief is only shown with `BRIEF_DEMO=1` (for
  `npm run compare` and demos — never set it in Vercel).

## Stack

| | |
|---|---|
| Framework | Next.js 16 (App Router, `src/`), React 19, TypeScript strict |
| Styling | Tailwind CSS v4 (CSS-first config in `src/app/globals.css` `@theme`) |
| Fonts | `next/font/google`: Geist, Geist Mono, Instrument Serif (vars `--font-geist*`, `--font-instrument-serif` → Tailwind `font-sans/mono/serif`) |
| Visuals | Hand-written SVG (focus dial, energy visual), absolutely positioned divs (renewal runway). **No chart library.** |
| State | One React context: `src/components/dashboard/BriefProvider.tsx` |
| Verify | Playwright (preinstalled globally) + pixelmatch: `npm run compare` |

## Commands

```bash
npm run dev          # http://localhost:3000
npm run build        # production build (must pass before commit)
npm start            # serve the build on :3000
npm run lint         # eslint (must be clean)
npm run typecheck    # tsc --noEmit
npm run compare      # needs a BRIEF_DEMO=1 build + `npm start`; diffs app vs design at 1440px
node scripts/compare-design.cjs 1800 400   # + side-by-side crop of a band → .compare/crop.png
npm run shoot:mobile # needs `npm start`; iPhone/360px/tablet screenshots + overflow check → .compare/mobile/
npm test             # vitest: ClickUp mapping + end-to-end loader against a fake ClickUp
npm run fake:linkedin # fake LinkedIn (OAuth + API) on :4020 — client cid/csecret; with
                     #   LINKEDIN_CLIENT_ID=cid LINKEDIN_CLIENT_SECRET=csecret
                     #   LINKEDIN_API_URL=http://localhost:4020/rest LINKEDIN_OAUTH_URL=http://localhost:4020/oauth/v2
npm run fake:clickup # fake ClickUp API on :4010 (token pk_test) for local demos:
                     #   CLICKUP_API_TOKEN=pk_test CLICKUP_API_URL=http://localhost:4010 npm run dev
```

`?at=HH:MM` in the URL pins the time of day, in Curaçao time (e.g. `/?at=09:37`).
If `next start` serves 500s for CSS/JS chunks after a rebuild, kill the old
server (`pkill -f next-server`), `rm -rf .next`, rebuild, restart.

## Layout of the code

```
src/app/layout.tsx            fonts + <html>
src/app/page.tsx              composes the page (sidebar + main column)
src/app/globals.css           design tokens (@theme), base, component classes, keyframes
src/data/types.ts             domain types = contract for future API adapters
src/data/brief.ts             sample data (verbatim from the design) → `mockBrief`
src/server/brief.ts           getBriefData(): 'use cache' + cacheLife("brief") — offlineBrief()
                              (or the sample brief with BRIEF_DEMO=1) with each live
                              integration patched in; failures show "couldn't reach X"
src/server/clickup/           api.ts (client) · adapt.ts (pure mapping, tested) · index.ts (loader + env config)
src/server/freshdesk/         api.ts (client) · adapt.ts (pure metrics, tested) · index.ts (loader + env config)
src/server/freshchat/         api.ts (reports client, CSV/zip) · adapt.ts (pure, tested) · index.ts (loader + store snapshot)
src/server/crm/               api.ts (Freshworks CRM client) · adapt.ts (pure Key clients mapping, tested) · index.ts (loader)
src/server/calendly/          api.ts (client) · adapt.ts (pure mapping) · index.ts (loader) · calendly.test.ts
src/server/linkedin/          config · oauth · api (client) · adapt (pure, tested) · index (loader, connect)
                              · routes (helpers for the two API routes)
src/server/store.ts           key-value store: Upstash Redis on Vercel, .data/store.json locally
src/app/api/linkedin/{connect,callback}/route.ts   one-time OAuth "Allow LinkedIn" flow
src/app/api/health/route.ts   GET /api/health — integration states + counts (no secrets)
src/app/api/setup/freshdesk    GET — whole-account ticket counts, sources, repeated (automated) subjects
src/app/api/setup/freshworks  GET — live check of the CRM + Freshchat keys (field/view names,
                              counts, which endpoints answer; no records) — src/server/freshworks/check.ts
src/test/                     ClickUp fixtures, fake ClickUp server, test stubs
src/lib/tones.ts              semantic tones {fg, tint}: red/blue/amber/mint/grey
src/lib/derive.ts             pure helpers (decisions list, duration formatting)
src/lib/time.ts               Curaçao business clock (all displayed times go through it)
src/components/ui/primitives  Pill, PillRow, Eyebrow, SectionHeader, Section, Field
src/components/dashboard/     one file per page block:
  BriefProvider   state + actions (done/later, approvals, nudges, open panels, energy loop)
  Background      fixed aurora/grid/noise backdrop
  Sidebar         nav w/ scroll-spy + live counts: fixed sidebar ≥lg, top bar + drawer <lg
  Hero, FocusDial greeting + 07:00–19:00 day dial
  EnergySection   "N things pulling → one direction" animated SVG
  SummaryCards    3 summary cards + business pulse strip
  NeedsSection    01 needs-you cards + today's calendar w/ meeting prep
  WaitingSection  02 · ProjectsSection 03 · ClientsSection 04 (renewal runway)
  ContentSection  05 week list / December month grid
  LinkedInSection 06 "<page> on LinkedIn": KPIs, followers/week chart, what's working, post ranking
  SupportSection 07 (Freshdesk; exports SupportTeamCard) · ChatSection 08 "YamaMi chat" (only when
                  Freshchat is configured, not in demo) · DecisionsSection 08/09 · EverythingElseSection 09/10
```

Section anchors (used by nav + scroll-spy): `#top #a-needs #a-waiting
#a-projects #a-clients #a-content #a-linkedin #a-support #a-chat #a-decisions #a-else`;
need cards also have `#need-0…` (the "Start" button scrolls to `#need-0`).

## Design rules (important — these are what keep it pixel-exact)

1. **Colors come from tokens.** Tailwind classes like `text-mint`, `text-muted-2`,
   `bg-panel`, or `T.red.fg` / `T.mint.tint` from `src/lib/tones.ts`. Don't invent
   new hexes; if the design has one we lack, add it to `@theme` with a name.
2. **Reuse the component classes** in `globals.css`: `.glass` (every card),
   `.eyebrow` (mono uppercase labels), `.pill` / `.pill-sm`, `.src-tag`,
   `.btn-primary/-outline/-neutral/-text/-link`, `.inset-panel`, `.row-divider`.
3. **Line-height:** the design uses the CSS `font:` shorthand, which resets
   line-height to `normal`. `body` is therefore `line-height: normal`. Only add a
   `leading-*` class when the design specifies one (`/1.5` → `leading-normal`,
   `/1.4` → `leading-[1.4]`). Tailwind `leading-normal` = 1.5, not `normal`.
4. **Box-sizing gotcha:** the design is `content-box`; Tailwind is `border-box`.
   Any element with padding/border **and** a width, max-width or flex-basis must
   add the padding+border to the number (e.g. calendar card basis 320→358px,
   post preview max-width 640→678px), or use `box-content`.
5. Font sizes use arbitrary values copied from the design (`text-[13.5px]`),
   never Tailwind's named sizes (they also set line-height).
6. Animations: keyframes `bdDrift1-3, bdPulse, bdFlow, bdRing, bdNow` live in
   `globals.css`; `prefers-reduced-motion` disables all motion.
7. Anything that reads the clock / `window` runs in `useEffect` (SSR-safe, and
   Next 16 Cache Components is on). Don't call `setState` synchronously in an
   effect body (lint rule) — use a timer/callback.
8. **Responsive.** Desktop (`lg`, ≥1024px) must stay pixel-identical to the
   design — put every responsive change behind an unprefixed/`sm:`/`max-sm:`
   value whose `lg` result is the design value, then re-run `npm run compare`.
   Below `lg`: sidebar → fixed 60px top bar + slide-in drawer (`MobileBar` in
   Sidebar.tsx), main gets `pt-[84px]`, sections `scroll-mt-[84px]`, 16px side
   gutters, 64px section gap. Below `sm` (<640px): energy labels become chips,
   support table becomes per-agent cards, coverage rows stack, renewal runway
   and December grid scroll sideways inside their cards. Nothing may make the
   page itself scroll sideways (`npm run shoot:mobile` reports overflow).
9. **Time zone: everything is Curaçao time** (`America/Curacao`, Willemstad,
   UTC−4, no DST) — the client lives there. Never use `getHours()`,
   `toLocaleString()` without `timeZone`, or other device-local time. Use
   `src/lib/time.ts`: `useBusinessNow()` for live values, `formatBusinessTime()`
   for API timestamps (UTC ISO → Curaçao HH:MM), `dateLine()` for the header.
   Server/first paint use `REFERENCE_TIME` (Mon 23 Nov 2026 09:37) to avoid
   hydration mismatches; the live clock takes over after mount.
10. The sidebar is `position: fixed` (not sticky) and `html` has
   `overscroll-behavior: none` — the user explicitly wants it to never move.

## How to work here

- Before finishing any UI change: `npm run lint && npm run typecheck && npm run build`,
  then `BRIEF_DEMO=1 npm run build && BRIEF_DEMO=1 npm start` + `npm run compare`
  + `npm run shoot:mobile` (look at the sheets; also check a normal build, where
  unconnected sections say "Not connected"). Expected vs design v2:
  total height 10701 (app 10700), sections within ±1px, pixel diff < 1%. Look at
  `.compare/diff.png` / a crop for anything new.
- Interactive parity was verified by clicking the same controls on both pages
  (Mark done, Later today, Nudge, Approve, Ask for changes, project & meeting
  toggles, Next week/December) — keep behaviour identical to `design-source.html`
  (`class Component` at the bottom holds the original logic).
- Keep data out of components: add/modify fields in `src/data/types.ts` +
  `src/data/brief.ts`; components consume them.
- Git: **production deploys from `claude/jolly-brahmagupta-g3yfdf`** (the repo's default branch; Vercel project in the "marchitect" team), not `main`. Push finished work to both. The user approved pushing
  finished, verified work straight to `main`; small, descriptive commits.
- **Never put AI/assistant names in anything pushed to GitHub** — no
  "Co-Authored-By"/session trailers in commit messages, no assistant name as
  git author, no mentions in code, comments or docs. Commit as
  `nazmulhuda743 <nazmulhuda743@users.noreply.github.com>`.
- The user prefers concise updates and an honest status (what's verified, what isn't).

## Data & integrations

- Flow: `page.tsx` (server) → `getBriefData()` → `<BriefProvider data>` →
  client components read `useBrief().data`. Server components get props.
  Contract: `BriefData` in `src/data/types.ts`. Data must be serializable.
- Cache profile `brief` in `next.config.ts`: stale 5 min, revalidate 120s,
  expire 1h — page and `/api/health` are prerendered and refreshed in the
  background every ~2 min (on Vercel too). Keep `stale` ≥ 300: below 5 min
  Next leaves the entry out of the App Shell and `next dev` logs a misleading
  "encountered URL data … outside `<Suspense>`" error for the page.
- Client components must render identical HTML on server and browser: round
  any `Math.sin/cos/atan2/hypot` result that ends up in a style string (Node
  and Chromium can differ in the last digit → hydration mismatch).
- `npm run compare` needs unpkg.com (the design export loads React/Babel from
  it). If the network blocks it, the design side renders ~900px tall; serve
  react@18.3.1 / react-dom@18.3.1 / @babel/standalone@7.29.0 from `npm pack`
  via `page.route("https://unpkg.com/**")`.
- **Secrets only in env vars, read only in `src/server/**`** (`import "server-only"`).
  Env vars: see `.env.example`. Never log or return tokens.
- `buildBrief()` starts from `offlineBrief()`: empty lists, `data.offline[part]`
  messages (calendar, waiting, projects, clients, content, linkedin, decisions,
  pulse), offline checks and `support.offline` cards. Each integration fills its
  own parts and clears their offline note; on failure the note becomes
  "Couldn’t reach X just now…". Components render `<NotConnected>` (primitives)
  for an offline part. With `BRIEF_DEMO=1` it starts from the sample instead and
  each integration replaces only its own items (e.g. needs whose `source`
  starts with "ClickUp"). Source states: live · off (not connected) · error
  ("retrying", amber) · setup · mock (sample, demo only).
- **ClickUp mapping** (`adapt.ts`, agreed with the user — confirm against the
  client's real workspace):
  "Me" = the token's owner, or `CLICKUP_USER` (email or id) if set.
  Needs you = open tasks assigned to me due ≤ end of today (Curaçao);
  Waiting = open tasks I created, assigned to others (+ closed <24h → Delivered);
  Projects = Lists (or Folders via `CLICKUP_PROJECT_LEVEL`) with open work or
  activity in 7 days, grouped by Space, max 12; health from the List status
  text if set, else derived (≥3 overdue, or ≥2 and >25% → risk; mine due ≤7d →
  needs you; 1 overdue → watch); Decided = tasks tagged `decision` done in the
  last 7 days; Team card = open / overdue / closed-7d.
  ~20 API calls per refresh (ClickUp limit: 100/min).
- Still to do for ClickUp: write actions (Mark done → close task, Nudge →
  comment) and tuning on real data.
- **Freshdesk** (CDS account only; YamaMi support isn't connected): tickets updated
  in the last 30 days (`include=stats`, ≤10 pages) + agents → the "CDS support"
  card in 07, the summary line above it (computed from both team cards) and
  the "Freshdesk · CDS" check in 09, plus up to 3 escalations in 01 "Needs
  you" (overdue past `due_by` / `is_escalated`, then no first reply past
  `fr_due_by`, then priority 4 urgent; "Open ticket" links to Freshdesk). Rules (in `adapt.ts`): Within SLA = first
  reply by `fr_due_by` for tickets created in 7 days (undecided ones skipped);
  open = status not 4/5; overdue = open past `due_by`; daily bars by Curaçao
  day (grey stub = nothing decided that day); agent slips below 95%. The
  table lists every agent plus an "Unassigned" row (tickets with no
  `responder_id`; never counted as a person slipping). The card's note lists the most overdue tickets
  ("Live" tag) — the design's hand-written notes can't come from the API.
  Automated mail (Zapier error emails, bounces, auto-replies, or any subject
  repeated ≥100× in 30 days — `splitAutomated`) is left out of every number;
  the note says how many, and ≥20 in 7 days adds a red "Freshdesk is flooded"
  card to 01 and marks the team "Flooded" (real case Dec 2026: a failing
  Zapier zap mailed the support inbox → ~90 junk tickets/day). Teams with
  unowned open tickets say so in the summary. `GET /api/setup/freshdesk` =
  whole-account counts (search API), sources, groups, repeated subjects.
  ~2–12 calls per refresh (Freshdesk limits are per minute, ≥50). Key is the
  user's "Tickets" API key (Basic auth, password "X"). Not yet checked against
  the real account. The CRM and Conversations keys exist but aren't used yet
  (CRM could feed Key clients: contract value + renewal dates).
- **Freshchat / Conversations → "YamaMi support"** (built 2026-12-09, not yet
  checked against the real account): Freshchat has no "list conversations"
  API, so it uses raw reports (POST /v2/reports/raw, poll, download CSV, maybe
  zipped): Conversation-Created, First-Response-Time, Conversation-Resolved,
  Conversation-Agent-Assigned (optional), 30 days each, one at a time, plus
  /v2/agents for names. Snapshot in the store, refreshed every
  `FRESHCHAT_REFRESH_MINUTES` (15); a pending or failing refresh keeps showing
  the last snapshot (≤7 days, its time in Sources); a report job is only
  restarted after 6h (the page refreshes only on visits, so a 15-min limit
  restarted it forever overnight). `GET /api/setup/freshchat` = job age +
  Freshchat's status per report. Rules in `freshchat/adapt.ts`: open = last (re)open after last
  resolve; Within SLA = first reply within `FRESHCHAT_FIRST_REPLY_MINUTES`
  (60), open chats with no reply past it count as missed; "Waiting" = open,
  no reply, past target; owner = last assignee, else first replier. Scope to
  YamaMi with `FRESHCHAT_CHANNELS` / `FRESHCHAT_GROUPS` (name contains);
  default channels = "yamami" (the shared account's YamaMi channels are "Chat
  with YamaMi", "YamaMi Korsow", "YamaMi Virtual Assistant"; the rest is CDS).
  Freshchat's /metrics endpoints answer HTTP 400 on this account.
  Since 2026-12-17 it is its own section 08 "YamaMi chat" (`data.chat`,
  `ChatSection`): summary line, open chats (late → no reply → replied →
  older backlog; channel, age, owner, "Open ↗" conv_url; never customer
  names), chats by channel (30 d), new chats per day (14 d), and the team
  card as "Who is answering"; sidebar item with the late count. Decisions and
  Everything else become 09/10 then. Support team (07) is Freshdesk only.
  In demo mode the old "YamaMi support" card in 07 is used instead (keeps
  the design compare unchanged). Check card source "Freshchat · YamaMi";
  "Freshchat" in Sources.
- **CRM → Key clients (04)**: the real CRM (checked 2026-12-11) has 36
  accounts with a standard `renewal_date` field, 0 deals, one pipeline. So
  default = "All Accounts" view, `renewal_date` in the next 60 days, value
  `won_deals_amount` (hidden when 0). `CRM_RENEWALS_FROM=deals` switches to
  open deals (`expected_close`, `amount`, optional `CRM_PIPELINE`). Health: Freshdesk open /
  overdue tickets for the same company (name match, `normName`) and the
  account's `last_contacted` (risk = overdue ticket and renews ≤30 days, or ≥3
  overdue; watch = any overdue, ≥3 open, or no contact for 30+ days). Signal
  and move are generated from those. Runway axis dates come from today
  (`clientsAxis`). Adds "CRM" to Sources.
- **Calendly** (`CALENDLY_API_TOKEN`, personal access token, read scopes):
  /users/me → active scheduled events Mon–Sun (Curaçao) → invitees of today's
  meetings (≤12 calls). Feeds "Today's calendar", the focus dial and hero
  legend (`data.schedule`, all kind "n"), meeting prep (goal = first booking
  answer, with = invitee names, context = other answers; emails never shown)
  and the "Calendar · This week" card in 09. Only Calendly bookings — not the
  rest of Bionda's calendar (Google Calendar would be needed for that).
- **LinkedIn** (company page only — personal profiles/drafts aren't available
  via API): CDS developer app "CDS Executive Dashboard" (client id
  86wvgkratkxrum), Community Management API Development tier requested
  2026-11-27 (legal name Caribglobal Data Services B.V., Caracasbaaiweg 199-A,
  Willemstad, Curaçao). Flow: sidebar "connect" → /api/linkedin/connect →
  LinkedIn → /api/linkedin/callback → token in store (TOFU: later reconnects
  must be admin of the same page, or LINKEDIN_ORGANIZATION_ID). Default page
  = CDS (1711421, `CDS_ORGANIZATION_ID`): the admin also runs Velto, which
  LinkedIn listed first. A stored token for another page → "connect" again. Data → section
  06 (sample from design v2 until connected): followers (networkSizes), weekly
  follower gains ×12 (follower statistics, WEEK), daily page stats ×60 days
  (share statistics, DAY) for "last 30 vs the 30 before", page posts (≤100,
  published, last 60 days) + per-post lifetime stats and format. Summary
  sentence and "What's working" insights are computed from the numbers
  (`adapt.ts`); the "Next week" tip only exists in the sample (needs a content
  plan). Also the "Posting" check card. ~8 calls per refresh, at most every 30
  min (snapshot in store) ≈ 384 calls/day < 500 dev-tier limit. Access tokens last 60 days; refresh tokens may not be
  granted → sidebar shows "reconnect" a week before expiry.

## Known, accepted differences from the design export

- Arrows `→ ↗ ↑` render in Geist Mono here; the export fell back to a system
  font for those glyphs (slightly wider). Ours is the intended font.
- ±1px vertical offsets from sub-pixel rounding.

## Roadmap

1. ✅ Desktop pixel-match with mock data.
2. Data adapters behind `src/data/types.ts`: ✅ ClickUp (API token), ✅ Freshdesk
   CDS (API key; incl. escalations in "Needs you"; YamaMi + client ticket
   signals not yet), Google Calendar (OAuth) — via Next route handlers / server code,
   secrets in env vars, never in the client. LinkedIn: the API doesn't expose
   another person's scheduled posts easily — likely needs a scheduler tool
   (e.g. the team's social tool) or manual input; decide with the user first.
3. Real actions (Mark done → ClickUp/Freshdesk updates, Approve → post status),
   persistence of local state.
4. ✅ Responsive / mobile pass.

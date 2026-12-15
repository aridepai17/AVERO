# Avero

<div align="center">

[![Next.js](https://img.shields.io/badge/Next.js-16-black?style=for-the-badge&logo=next.js)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org/)
[![Tailwind](https://img.shields.io/badge/Tailwind-4-38B2AC?style=for-the-badge&logo=tailwind-css)](https://tailwindcss.com/)
[![Clerk](https://img.shields.io/badge/Clerk-7-6C47FF?style=for-the-badge&logo=clerk)](https://clerk.com/)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres-3ECF8E?style=for-the-badge&logo=supabase)](https://supabase.com/)
[![Groq](https://img.shields.io/badge/Groq-AI-5B21B6?style=for-the-badge&logo=groq)](https://groq.com/)
[![pnpm](https://img.shields.io/badge/pnpm-11-f69220?style=for-the-badge&logo=pnpm)](https://pnpm.io/)

**Turn any public GitHub repository into an accurate dependency map built from real parsed imports - see how files connect, what depends on what, and what breaks when something changes.**

![Avero Hero](avero/public/pictures/hero1.png)

[Features](#-features) • [Tech Stack](#-technology-stack) • [Getting Started](#-getting-started) • [Architecture](#-architecture) • [Contributing](#-contributing)

</div>

---

## What is Avero?

**Avero** turns a public GitHub repository into an explorable dependency map. Sign in, paste a repository URL, and Avero parses every TypeScript and JavaScript file, resolves every import, re-export, dynamic import, and `require()`, then renders folders as boxes and imports as lines between them.

Open a folder into its files. Select a file and see what it imports, what imports it, and what breaks two levels out if it changes. Ask the repository a question and watch it look the answer up from the real parsed graph.

**The problem:** Codebases now routinely contain code nobody on the team has read. An agent wrote it, someone confirmed it worked, it shipped - but structure accumulates that nobody chose. Files importing through three layers of re-exports. A utility forty files depend on. A module nothing has referenced in months. Answering "what depends on this file" today means reading imports one file at a time, which stops working at around thirty files and stops being attempted past a hundred.

**The solution:** Avero parses the code and draws the shape. Every box and every line comes from really parsing the code - the AI explains and labels, it never decides what is connected.

![Avero Info](avero/public/pictures/info1.png)

---

## Key Features

### Dependency Mapping

![Avero Dependency Map](avero/public/pictures/hero2.png)

- **Real parse, real edges**: Every connection resolved from syntax, not guessed by an AI model
- **Folders as boxes**: Collapse and expand directories into readable nodes
- **Fan-in / fan-out**: See how many files depend on each file, and how many each file depends on
- **Blast radius**: Follow dependency chains two levels out from any selection
- **Coverage reporting**: How much of the repository was parsed, and exactly why the rest was skipped

### Framework Adapters

- **Next.js**: Pages, API routes, server actions, layouts, loading/error UI, middleware, metadata
- **NestJS**: Controllers, resolvers, gateways, services, modules, entities, DTOs, repositories, middleware, guards, interceptors, pipes, filters
- **Express**: Routers, controllers, services, models, middleware
- **Docusaurus**: Pages, React components, theme overrides
- **React**: Components, hooks
- **Pluggable**: Framework knowledge lives in adapters, never in the parser

### AI Explanations

![Avero AI Explanations](avero/public/pictures/hero3.png)

- **File explanations**: What a file does and what part it plays between its dependencies and dependents
- **Folder explanations**: What kind of code lives in a folder and how it connects outward
- **File labeling**: AI labels files no convention identified, choosing from a fixed taxonomy
- **Ask panel**: Ask the repository a question; the agent looks facts up in the parsed graph rather than recalling them
- **Traced and cached**: Every AI call is traced through LangSmith and cached - cache hits show as runs with no model call

### Organizations & Teams

![Avero Organizations](avero/public/pictures/hero4.png)

- **Sign-in with GitHub, Google, or email** via Clerk
- **Organizations**: Every analysis belongs to an organization; invite teammates into one
- **Row-level security**: Supabase Postgres RLS enforces organization isolation - rows belong to an organization and nothing leaks across them
- **Public repositories only**: No tokens stored, no private repo access

### Performance & Limits

- **Archive size cap**: 100 MB download, 500 MB extracted, 50,000 entries maximum
- **Stale run recovery**: Runs older than 5 minutes are marked stale and can be restarted
- **Ask rate limits**: 6 fresh questions per minute, 30 per day per user (cached answers unlimited)
- **Chunked storage**: Files, edges, roles, and routes written in bounded database chunks

---

## 🛠️ Technology Stack

### Frontend

| Technology         | Purpose                          |
| ------------------ | -------------------------------- |
| **Next.js 16**     | App Router framework             |
| **React 19**       | UI library                       |
| **TypeScript 5**   | Static typing, strict mode       |
| **Tailwind CSS 4** | Utility-first CSS                |
| **Clerk**          | Authentication and organizations |
| **React Flow**     | Dependency graph rendering       |
| **dagre**          | Graph layout                     |
| **Geist**          | System font (sans + mono)        |

### Parser

| Technology   | Purpose                                             |
| ------------ | --------------------------------------------------- |
| **ts-morph** | TypeScript/JavaScript parsing and import resolution |
| **Node.js**  | Standalone script execution (no framework imports)  |

### Backend & Infrastructure

| Technology     | Purpose                                                         |
| -------------- | --------------------------------------------------------------- |
| **Supabase**   | PostgreSQL database with row-level security                     |
| **PostgREST**  | Auto-generated API over the database                            |
| **LangSmith**  | AI call tracing                                                 |
| **Groq**       | AI model inference (gpt-oss-120b explain, gpt-oss-20b classify) |
| **OpenAI SDK** | Wrapped client for Groq-compatible API                          |

### Package Management

| Technology  | Purpose                       |
| ----------- | ----------------------------- |
| **pnpm 11** | Package manager and workspace |

---

## 📁 Project Structure

```
avero/
├── app/                          # Next.js App Router
│   ├── page.tsx                  # Landing page (signed out) / workspace dashboard (signed in)
│   ├── layout.tsx                # Root layout with ClerkProvider and theme
│   ├── sign-in/                  # Clerk sign-in page
│   ├── sign-up/                  # Clerk sign-up page
│   ├── start/                    # First-time onboarding (organization resolution)
│   │   ├── page.tsx
│   │   ├── activate.tsx
│   │   └── actions.ts            # resolveOrganization server action
│   ├── api/
│   │   ├── tools/[tool]/route.ts # Agent tool proxy routes
│   │   └── analyses/[id]/ask/route.ts # Ask panel endpoint
│   └── (workspace)/              # Authenticated workspace routes
│       ├── layout.tsx            # Workspace shell, org guard
│       ├── actions.ts            # submitAnalysis, rerunAnalysis server actions
│       └── analyses/[id]/        # Analysis detail pages
│           ├── page.tsx          # Map view or progress view
│           └── actions.ts
├── components/                   # React components
│   ├── landing/                  # Landing page components
│   │   ├── landing-page.tsx
│   │   ├── hero-form.tsx
│   │   └── illustrations.tsx
│   ├── map/                      # Dependency map components
│   │   ├── dependency-map.tsx
│   │   ├── nodes.tsx
│   │   ├── swatch.tsx
│   │   └── layout.ts
│   ├── analysis-view.tsx         # Map + detail panel container
│   ├── analysis-header.tsx       # Analysis title, repo, progress
│   ├── workspace-dashboard.tsx   # Signed-in home
│   ├── workspace-shell.tsx       # Workspace layout shell
│   ├── shell.tsx                 # Shared shell
│   ├── ask-pane.tsx              # AI Q&A panel
│   ├── detail-pane.tsx           # Selected file detail
│   ├── submit-form.tsx           # Repository URL submission
│   ├── category-rail.tsx         # Role category filter
│   ├── confirm-repo-banner.tsx   # Repo confirmation banner
│   ├── coverage-banner.tsx       # Coverage stats banner
│   ├── progress/                 # Analysis progress components
│   ├── state-mark.tsx
│   ├── theme-control.tsx
│   └── routes-table.tsx
├── lib/                          # Core libraries
│   ├── ai/                       # AI client, prompts, tasks
│   │   ├── client.ts             # OpenAI client wrapped for LangSmith tracing
│   │   ├── prompts.ts            # System prompts and message builders
│   │   └── tasks.ts              # AI task definitions
│   ├── parser/                   # Standalone repository parser (ts-morph)
│   │   ├── index.ts              # parseRepository entry point
│   │   ├── walk.ts               # Repository walking and project detection
│   │   ├── extract.ts            # Import/export extraction
│   │   ├── resolve.ts            # Import resolution (aliases, index, re-exports)
│   │   ├── graph.ts              # Edge deduplication and fan counts
│   │   ├── types.ts              # Parser type definitions
│   │   ├── contract.ts           # Parser-application contract
│   │   └── adapters/             # Framework adapters
│   │       ├── nextjs.ts
│   │       ├── nestjs.ts
│   │       ├── express.ts
│   │       ├── docusaurus.ts
│   │       ├── react.ts
│   │       └── fallback.ts
│   ├── graph/                    # Pure graph calculations
│   │   ├── view.ts               # Map view construction
│   │   ├── detail.ts             # Detail panel data
│   │   ├── highlight.ts          # Highlight propagation
│   │   ├── fold.ts               # Folder folding
│   │   ├── insights.ts           # Graph insights
│   │   ├── reach.ts              # Reachability (blast radius)
│   │   ├── categories.ts         # Role categorisation
│   │   └── labels.ts             # Edge labels
│   ├── analysis/                 # Stored analysis loading
│   │   ├── load.ts
│   │   └── context.ts
│   ├── pipeline/                 # Analysis pipeline (fetch → select → parse → store)
│   │   ├── run.ts                # Run execution with claim/supersede logic
│   │   ├── submit.ts             # Repository submission with dedup
│   │   ├── store.ts              # Chunked database storage
│   │   ├── stages.ts             # Stage definitions and staleness
│   │   └── github.ts             # GitHub archive download
│   ├── supabase/                 # Database clients and types
│   │   ├── server.ts             # Clerk-token-bearing Supabase client
│   │   ├── admin.ts              # Admin (service role) Supabase client
│   │   └── database.types.ts     # Generated Supabase types
│   ├── env.ts                    # Strict environment validation at startup
│   ├── theme.ts                  # Theme (system/light/dark) cookie handling
│   ├── roles.ts                  # File role taxonomy and framework mappings
│   ├── agent-token.ts            # HS256 JWT for agent tool isolation via RLS
│   ├── ask-guard.ts              # Ask rate limiting and caching
│   └── time.ts                   # Relative time formatting
├── scripts/                      # Utility scripts
│   ├── parse.ts                  # Standalone parse script
│   └── map-counts.ts             # Map statistics script
├── supabase/migrations/          # Database migrations
│   ├── 20261115135231_revoke_rls_trigger_execute.sql
│   ├── 20261202120358_roles_and_routes.sql
│   ├── 20261206000000_agent_token_rls.sql
│   └── 20261216000000_ask_threads.sql
├── public/pictures/              # Screenshots
│   ├── hero1.png
│   ├── hero2.png
│   ├── hero3.png
│   ├── hero4.png
│   ├── info1.png
│   ├── high-level architecture diagram.png
│   ├── repo analysis pipeline diagram.png
│   ├── ask panel data flow diagram.png
│   └── auth and organization model diagram.png
├── docs/                         # Design documents
│   ├── project-doc.md            # Product decisions and reasoning
│   └── specs/phase-01.md         # Phase 1 specification
├── CLAUDE.md                     # Project rules and conventions
├── skills-lock.json              # Locked agent skills
├── package.json
├── pnpm-workspace.yaml
├── next.config.ts
├── tsconfig.json
└── eslint.config.mjs
```

---

## 🏗️ Architecture

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        User's Browser                           │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                      Next.js Frontend                    │   │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐  │   │
│  │  │ Landing  │  │ Dashboard│  │   Map    │  │   Ask    │  │   │
│  │  │   Page   │  │          │  │  View    │  │  Panel   │  │   │
│  │  └──────────┘  └──────────┘  └──────────┘  └──────────┘  │   │
│  └──────────────────────────────────────────────────────────┘   │
│                              │                                  │
│           Clerk Auth         │                                  │
│           (GitHub/Google)    │                                  │
└──────────────────────────────┼──────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│                     Next.js API Routes                          │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │  /api/tools/[tool]        │  Agent tool proxy             │  │
│  │  /api/analyses/[id]/ask   │  Ask panel endpoint           │  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
│              Groq AI (Explanations)                             │
│              LangSmith (Tracing)                                │
└──────────────────────────────┼──────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────┐
│                     Supabase (PostgreSQL)                       │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐         │
│  │ analyses │  │   files  │  │   edges  │  │   routes │         │
│  │ projects │  │ file_roles │ ask_threads  │ ai_cache │         │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘         │
│                                                                 │
│                    Row-Level Security                           │
└─────────────────────────────────────────────────────────────────┘
```

![High-Level Architecture](avero/public/pictures/high-level%20architecture%20diagram.png)

### Data Flow - Repository Analysis

```
User Pastes GitHub URL
        │
        ▼
┌─────────────────┐
│ Clerk Auth      │ ← Verify user identity & organization
│ + Organization  │
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ submitAnalysis  │ ← Create analysis row (dedup by project)
│ server action   │   One analysis per repo per org
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ claimAnalysis   │ ← Lock row with pg advisory lock
│ (Postgres RPC)  │   Stale runs can be taken over
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ fetch           │ ← Resolve HEAD commit via GitHub API
│                 │   Download tar.gz archive (capped at 100 MB)
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ select          │ ← Walk repository, detect projects
│                 │   Exclude node_modules, dot-directories
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ parse           │ ← ts-morph parse every TS/JS file
│                 │   Resolve imports (aliases, index, re-exports)
│                 │   Extract edges: import, re-export, dynamic, require
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ store           │ ← Write files, edges, roles, routes
│                 │   Chunked DB writes with started_at verification
└────────┬────────┘
         │
         ▼
    Map ready for exploration
```

![Repository Analysis Pipeline](avero/public/pictures/repo%20analysis%20pipeline%20diagram.png)

### Ask Panel Data Flow

```
User Asks Question
        │
        ▼
┌─────────────────┐
│ askCacheKey     │ ← SHA-256 of analysis + selection + message
│ (cache check)   │   Cache hit = no model call, still traced
└────────┬────────┘
         │ (miss)
         ▼
┌─────────────────┐
│ consumeAskQuota │ ← Rate limit: 6/min, 30/day per user
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ Graph lookup    │ ← Arithmetic over edge list (no AI walking)
│                 │   Reachability, fan-in/out, route resolution
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│ Groq AI         │ ← Explains from real neighbours only
│                 │   Never names a file not in the input
└────────┬────────┘
         │
         ▼
    Answer + lookup steps shown
```

![Ask Panel Data Flow](avero/public/pictures/ask%20panel%20data%20flow%20diagram.png)

### Auth & Organization Model

![Auth & Organization Model](avero/public/pictures/auth%20and%20organization%20model%20diagram.png)

## Core Principles

### Every box and every line comes from really parsing the code

The AI may explain and label. It may never decide that two files are connected, and it may never walk the graph when arithmetic can do it instead. A dependency graph that is ninety percent right is worse than no graph, because there's no way to tell which ten percent is wrong.

### The parser is standalone

It takes a directory path and returns files, edges, and a coverage report. It does not know the web framework exists, does not know the database exists, and must run from a plain script with nothing else running. Framework knowledge lives in adapters - `if (framework === ...)` inside parsing code means the layering has failed.

### Graph calculations are pure functions

Over a list of files and a list of edges. No data fetching inside them, nothing to mock in order to check them.

### Row-level security is on by default

Every table in Supabase has RLS enabled. A table with security enabled and no policy yet returns nothing (visible). A table where someone forgot to enable it returns everything silently (impossible, not unlikely).

### Every AI call is traced and cached

With the cache read inside the traced function, so a cache hit appears as a recorded run containing no model call. That's what makes the cache verifiable rather than assumed.

### It explains, it does not review

No scores, grades, severity badges, or "issues found". Once there's a number, people argue with the number instead of reading the map.

---

## 🚀 Getting Started

### Prerequisites

- **Node.js** 20.x or higher
- **pnpm** 11.x or higher
- A **Clerk** account (clerk.com)
- A **Supabase** project (supabase.com)
- A **Groq** API key (groq.com)
- A **LangSmith** account (optional, for tracing)

### 1. Clone the repository

```bash
git clone https://github.com/aridepai17/AVERO.git
cd avero
```

### 2. Install dependencies

```bash
pnpm install
```

### 3. Set up environment variables

Create a `.env.local` file in `avero/`:

```env
# Clerk Authentication
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=your-clerk-publishable-key
CLERK_SECRET_KEY=your-clerk-secret-key
NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in
NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up
NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL=/
NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL=/

# Supabase
NEXT_PUBLIC_SUPABASE_URL=your-supabase-project-url
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-supabase-anon-key
SUPABASE_SECRET_KEY=your-supabase-service-role-key
SUPABASE_JWT_SECRET=your-supabase-jwt-secret

# Groq AI
GROQ_API_KEY=your-groq-api-key

# LangSmith Tracing (optional)
LANGSMITH_TRACING=true
LANGSMITH_API_KEY=your-langsmith-api-key
LANGSMITH_PROJECT=avero

# Ask rate limits (optional, defaults shown)
ASK_RATE_LIMIT_PER_MINUTE=6
ASK_RATE_LIMIT_PER_DAY=30
```

Environment variables are validated at startup via `avero/next.config.ts` - a missing key crashes `next dev` / `next build` immediately rather than surfacing later as a vague error.

### 4. Set up the database

Apply the Supabase migrations:

```bash
# Using the Supabase CLI
supabase db push

# Or apply migrations manually through the Supabase SQL editor
```

Migrations are in `avero/supabase/migrations/`:

- `20261115135231_revoke_rls_trigger_execute.sql`
- `20261202120358_roles_and_routes.sql`
- `20261206000000_agent_token_rls.sql`
- `20261216000000_ask_threads.sql`

### 5. Run the development server

```bash
pnpm dev
```

Open http://localhost:3000

### 6. Available scripts

| Script              | Description                                   |
| ------------------- | --------------------------------------------- |
| `pnpm dev`          | Start Next.js dev server with Turbopack       |
| `pnpm build`        | Build for production                          |
| `pnpm start`        | Start production server                       |
| `pnpm lint`         | Run ESLint                                    |
| `pnpm typecheck`    | Run TypeScript type checking (`tsc --noEmit`) |
| `pnpm parse`        | Run the standalone parser script              |
| `pnpm map-counts`   | Run map statistics script                     |
| `pnpm format`       | Format with Prettier                          |
| `pnpm format:check` | Check formatting with Prettier                |

---

## 📖 Usage Guide

### Analyzing a Repository

1. Sign in with GitHub, Google, or email
2. You're automatically placed inside an organization (created on first sign-in)
3. Paste a public GitHub repository URL (e.g. `https://github.com/owner/repo` or just `owner/repo`)
4. Avero fetches the archive at HEAD, parses every TypeScript and JavaScript file, and stores the map
5. Watch the progress through stages: Fetch → Select → Parse → Store
6. Once complete, explore the dependency map

### Exploring the Map

- **Folders appear as boxes** - click to expand into individual files
- **Select a file** to open the detail pane: what it imports, what imports it, its role, fan-in and fan-out
- **Use the category rail** to filter files by role (page routes, API endpoints, components, hooks, utilities, etc.)
- **Follow dependency chains** to see blast radius - what breaks two levels out if a file changes
- **Coverage banner** shows how much of the repository was parsed and why anything was skipped

### Asking the Repository

- Open the Ask panel from any analysis
- Ask about a specific file, a folder group, or the whole repository
- The answer comes from looking up facts in the parsed graph, not from model recall
- Lookup steps are shown before the answer
- Cached answers are unlimited and free; fresh questions are rate-limited (6/min, 30/day)

### Organizations

- Every analysis belongs to an organization
- Invite teammates into your organization via Clerk
- Row-level security ensures you only see your own organization's analyses
- Switch between organizations from the workspace

---

## Parser Details

### Supported Import Kinds

| Kind             | Description                            |
| ---------------- | -------------------------------------- |
| `import`         | Static ES module imports               |
| `re-export`      | Re-exports (`export { x } from '...'`) |
| `dynamic-import` | `import()` expressions                 |
| `require`        | CommonJS `require()` calls             |

### Resolution Outcomes

| Outcome      | Meaning                                                      |
| ------------ | ------------------------------------------------------------ |
| `internal`   | Resolved to a file inside the repository (becomes an edge)   |
| `external`   | Resolved to an npm package or Node built-in                  |
| `excluded`   | Resolved to a file in an excluded directory                  |
| `unresolved` | Could not be resolved (non-literal path, missing file, etc.) |

### Coverage

The parser reports:

- Files found, parsed, and skipped (with reasons)
- Import coverage by kind and outcome
- External packages and built-ins counted
- Excluded directories listed
- Omitted routes (method or full pattern not in syntax)
- Withheld routes (project-wide uncertainty, e.g. runtime-computed prefixes)

---

## 🤝 Contributing

Avero is spec-driven. Nothing gets built without a spec:

- `avero/docs/project-doc.md` - product decisions and reasoning
- `avero/docs/specs/phase-NN.md` - one per phase, behaviour and acceptance check

Read `avero/CLAUDE.md` for the project rules before contributing. Key constraints:

- **Never decide that two files are connected** - edges come from real import resolution only
- **Never invent something to fill a gap** - absent beats approximate
- **Don't install a package without asking**
- **Don't build ahead of the current phase**
- **Don't grade the code** - this explains a codebase, it doesn't review one
- **Don't leave the build broken**

### Development Workflow

1. Read `CLAUDE.md` and the current phase spec in `docs/specs/`
2. Create a feature branch
3. Implement the spec
4. Run `pnpm typecheck`, `pnpm lint`, and `pnpm build`
5. Submit a pull request

---

## License

This project is licensed under the MIT License.

---

## Support

- 🐛 **Issues**: Report bugs on GitHub
- 📖 **Docs**: See `docs/project-doc.md` for product decisions, `docs/specs/` for phase specifications, and `CLAUDE.md` for project rules

---

<div align="center">

**Every box and every line comes from really parsing the code.**

[GitHub](https://github.com/aridepai17/AVERO)

</div>

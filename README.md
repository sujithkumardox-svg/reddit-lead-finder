This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

## Environment Variables

Copy `.env.local` and set the following:

| Variable | Required | Description |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes | Supabase anon/publishable key. |
| `NEXT_PUBLIC_API_BASE_URL` | Yes (frontend scan start/status) | Backend scan API origin, for example `http://localhost:3001`. Never put secrets in this value. |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Yes | Server-only. Powers the AI website analysis used when creating a project (`/projects/new`). Never expose this with a `NEXT_PUBLIC_` prefix. |
| `AI_MODEL` | No | Google Gemini model id used for website analysis. Defaults to `gemini-3.5-flash`. |
| `REDDIT_CLIENT_ID` | Yes (for scanning) | Server-only. Reddit app client id, used by the Reddit Scanner to authenticate with Reddit's API. |
| `REDDIT_CLIENT_SECRET` | Yes (for scanning) | Server-only. Reddit app client secret. Never expose this with a `NEXT_PUBLIC_` prefix. |
| `REDDIT_USER_AGENT` | Yes (for scanning) | Server-only. User agent string sent with every Reddit API request (Reddit requires a descriptive, unique user agent), e.g. `RedditLeadFinder/1.0 (by u/your-username)`. |
| `APIFY_TOKEN` | Yes (for the scan worker) | Server-only. Apify token used by `harshmaur/reddit-scraper`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes (backend API, scan worker, and scheduler) | Server-only. The backend API uses it to create durable `scan_jobs`. The worker and scheduler use it to claim and update those jobs. Never expose this with a `NEXT_PUBLIC_` prefix. |
| `FRONTEND_ORIGIN` | Yes (backend API) | Exact frontend origin allowed by CORS, for example `http://localhost:3000`. A comma-separated list is also accepted. Do not use `*`. |
| `FRONTEND_ORIGINS` | No | Optional extra comma-separated frontend origins, such as approved preview URLs. Each value must be an exact `http` or `https` origin. |
| `APIFY_INITIAL_SCAN_MAX_COST_USD` | No | Initial-scan Actor charge cap. Defaults to `0.40`. |
| `APIFY_DAILY_SCAN_MAX_COST_USD` | No | Daily-scan Actor charge cap. Defaults to `0.25`. |
| `REDDIT_SEARCH_SORT` | No | `relevance` or `new`. Defaults to `relevance`. |

## Scan API

The customer-facing scan API is a separate Node process:

```bash
npm run api:scan
```

It authenticates the Supabase Bearer token, checks project ownership, and creates or reads durable `scan_jobs`. It does not scrape Reddit. The independent worker remains the only scan executor. `GET /health` reports that the API process is running and does not expose secrets.

## Scan worker

The durable Apify worker is a separate Node process:

```bash
npm run worker:scan
```

It claims `scan_jobs`, starts or resumes one Harsh Maur Actor run, and writes raw posts to `scraped_reddit_posts`. It is hosting-agnostic and can run on Railway.

## Scan scheduler

The daily scheduler is a separate Node process:

```bash
npm run scheduler:scan
```

It creates due daily `scan_jobs` only after a successful initial scan. It does not start Apify runs. The worker claims those jobs independently. Both processes can run as separate services from the Next.js app.

## Hosting

The Next.js frontend, scan API, scan worker, and scan scheduler are independent processes. They can run together on Railway, or with the frontend on Vercel and the API/worker/scheduler on Railway or another suitable provider.

Configure environment variables on each process:

| Process | Required variables |
| --- | --- |
| Next.js frontend | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_API_BASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY` |
| Scan API | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `FRONTEND_ORIGIN`, optional `FRONTEND_ORIGINS` |
| Scan worker | `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `APIFY_TOKEN` |
| Scan scheduler | `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |

Customer scan start and status use `NEXT_PUBLIC_API_BASE_URL` and send the signed-in user's Supabase access token as `Authorization: Bearer`. The backend validates that token with Supabase Auth. `SUPABASE_SERVICE_ROLE_KEY` stays on the backend API, worker, and scheduler.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

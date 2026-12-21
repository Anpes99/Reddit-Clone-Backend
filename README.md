# Full-stack Reddit Clone

![Backend tests](https://github.com/Anpes99/Reddit-Clone-Backend/actions/workflows/test.yml/badge.svg) ![Frontend tests](https://github.com/Anpes99/Reddit-Clone-Frontend/actions/workflows/test.yml/badge.svg)

A Reddit-style community platform built end to end with **React, Redux Toolkit, TypeScript, Node.js/Express, PostgreSQL and Redis**. It has semantic post search with vector embeddings, asynchronous image moderation through a background job queue with persistent user notifications of the outcome, AI moderation of third-party news content, real-time voting and presence over authenticated WebSockets, JWT auth with refresh-token rotation, role-based moderator permissions, and **indexed, cursor-paginated feeds and search benchmarked on 2M posts and 9.5M comments (up to 678× faster than the previous version)**.

**[Live demo](https://reddit-clone-app-1234512345-fecf0e20e036.herokuapp.com/)** · [Frontend repository](https://github.com/Anpes99/Reddit-Clone-Frontend) · [Backend repository](https://github.com/Anpes99/Reddit-Clone-Backend)

| Demo login   |             |
| ------------ | ----------- |
| **Username** | `demo_user` |
| **Password** | `password`  |

## Demo video
### Part 1 – Full Application Walkthrough (11 minutes)
Logged-in user, homepage, responsive layout, navigation sidebar, user joined subreddits list, subreddit pages, subreddit and user hovercards, user page (overview/posts/comments feeds), creating new post and comment, editing comment, deleting comment, nested comments, post/comment votes, semantic search, fuzzy search sorted by newest, fuzzy subreddit search, creating new subreddit, subreddit settings edit (icon, background image, description), editing and deleting a post.

![Watch Part 1](https://img.youtube.com/vi/Ra89pdvbyjE/maxresdefault.jpg)

[▶ Watch Part 1 on YouTube (11 min)](https://youtu.be/Ra89pdvbyjE)

### Part 2 – Full Application Walkthrough (7 minutes)
New user creation, email verification, log in, editing user settings (avatar img, introduction and profile page background image), forgotten password recovery and new user creating subreddit, joining subreddits, creating post and comment.

![Watch Part 2](https://img.youtube.com/vi/YZEjl5ZtK-w/maxresdefault.jpg)

[▶ Watch Part 2 on YouTube (7 min)](https://youtu.be/YZEjl5ZtK-w)

## Tech Stack

- **Frontend:** React 18, Redux Toolkit, React Router, Tailwind CSS, Material UI, Formik + Yup, Socket.IO client
- **Backend:** TypeScript (strict mode), Node.js, Express, PostgreSQL (pgvector, pg_trgm), Sequelize ORM + migrations, Redis, BullMQ, Socket.IO, Joi, Pino
- **Auth & security:** JWT access tokens, rotating refresh tokens revoked in Redis, email verification, Helmet, CSRF origin checks, Redis-backed rate limiting
- **Integrations:** Voyage AI embeddings, Sightengine image moderation, OpenAI Moderation API, NewsAPI, AWS S3, Brevo + Nodemailer
- **Testing & tooling:** Jest (ts-jest), React Testing Library, PostgreSQL integration tests, GitHub Actions CI, Docker Compose, ESLint, Prettier
- **Deployment:** Heroku

## Engineering Highlights

### Backend & data

**Semantic post search with pgvector**
Posts are embedded with Voyage AI and stored in a pgvector column with an HNSW index, so "top" search ranks results by meaning rather than keywords. The 300 best matches for a query are cached in Redis for 10 minutes and its embedding for 24 hours, so the next pages of results and repeated searches don't run the vector query or call the embedding API again. Newest-first search uses PostgreSQL trigram similarity instead.

**Counters maintained by database triggers**
User karma, post comment counts, nested reply counts and subreddit member counts are kept in sync by PostgreSQL triggers instead of application code, so they stay correct when requests overlap. Nested reply counts use a recursive query to update every ancestor comment, and karma ignores votes on your own content.

**Concurrency-safe voting**
Each vote change runs in a database transaction, and the vote row is only updated if it still holds the value that was read. Two votes arriving at the same moment can't be double-counted or leave the score out of sync.

**Typo-tolerant subreddit search**
Subreddit search uses `pg_trgm` word similarity, so near-misses still match. Results are ranked by similarity, then by member count.

**Leaderboard with history**
A scheduled job rebuilds the top-50 subreddit leaderboard every hour and keeps one snapshot per day, which powers the rank-change indicators on the top communities leaderboard.

**Asynchronous image moderation with a job queue**
Posts with images are saved as pending and stay hidden until their image has been checked, so the API responds right away instead of waiting on a third-party service. Creating the post adds a job to a Redis-backed BullMQ queue, and a worker processes up to 5 jobs at a time, sending each image to Sightengine to detect unsafe content. Failed checks are retried 3 times with exponential backoff, and a post whose check keeps failing is marked as failed and never shown. Unchecked and flagged posts are filtered out of feeds, search results, post pages, profiles and contribution counts. When moderation finishes, the worker saves an approved or rejected notification for the author, which is shown the next time they open the app if they've left.

**AI moderation of third-party news content**
The trending section on the home page shows headlines from NewsAPI, and every article is checked with OpenAI's multimodal `omni-moderation-latest` model before it reaches the client. The headline, description and thumbnail image are checked together in one request, and articles flagged as unsafe are dropped. Articles are moderated in parallel, and if the check fails, the article is hidden. The moderated list is cached in Redis for an hour, and each article's verdict for 24 hours, so headlines that are still trending aren't checked again.

**Centralized error handling and structured logging**
Every failure goes through a single Express error handler, so the API always answers with the same `{ code, message, details }` shape, whether it's a 404, an auth failure, a validation error, a CSRF rejection or a rate limit. Unexpected errors are logged on the server and the client only gets a generic 500, so internal details never leak. Pino logs every request, as readable output in development and JSON in production.

### Scalability
**Cursor pagination with matching indexes**
Every feed (home, subreddit, user page and post comments) pages with a cursor instead of an offset, and without counting every matching row on each request. Each page continues from the last item of the previous one, using an index in the feed's exact sort order, with the row id as a tiebreaker so no item is skipped or repeated. A deep page costs the same as the first one, which made the home and subreddit feeds 80–280× faster on 2M posts (see [Performance](#performance)).

**Search that reads only one page of rows**
Newest-first post search runs text matches and subreddit-name matches as separate queries that each walk an index newest-first and stop after one page. Posts from matching subreddits are read with a `LATERAL` join, one index range per subreddit, and the two lists are merged in the API. Subreddit search uses a trigram GiST index ordered by similarity, so it doesn't score every subreddit.

**Post comments loaded in pages**
The post page loads top-level comments 20 at a time, instead of loading every comment along with the post.

**Stateless API that runs as multiple instances**
The API keeps no state in memory, so several copies can run behind a load balancer. The Socket.IO Redis adapter delivers live vote updates to viewers on every instance. The count of users viewing a subreddit lives in a Redis sorted set: entries older than 60 seconds are dropped, and each instance pushes the count only to its own connected viewers. Rate limits, refresh tokens and cached news moderation results are already stored in Redis, so they apply across instances too.

**Separate processes for the API, the worker and scheduled jobs**
The image moderation worker and the scheduled jobs each run in their own process with their own entry point, so they can be scaled or restarted without touching the API. Migrations are a separate command, so multiple API instances never try to migrate the database at the same time.

**Graceful shutdown**
On SIGTERM, each process stops accepting new work, waits for running jobs to finish, then closes its database and Redis connections. If that takes longer than 20 seconds it exits anyway, which keeps it inside the 30-second limit container platforms usually allow before killing a process. A /healthz endpoint lets a load balancer or orchestrator check that the API is up.



### Security

**Refresh-token rotation with revocation**
Access tokens last 15 minutes. Each refresh token has an ID stored in Redis. Refreshing deletes the old ID and issues a new token, so a stolen refresh token stops working after one use, and logging out revokes it immediately. The refresh token lives in an httpOnly, SameSite cookie scoped to `/api/auth`, so page scripts can't read it.

**CSRF protection and security headers**
Every state-changing request is rejected unless its `Origin` header matches the frontend's origin. Helmet sets a Content Security Policy, blocks the site from being framed to prevent clickjacking, and enables HSTS in production. Passwords are hashed with bcrypt. Unexpected errors reach the client only as a generic 500, so stack traces and other internal details are never sent.

**Rate limiting on every entry point**
Login (30 per minute per IP), sign-up (5 per 15 minutes and 20 per day per IP), posting and commenting (5 per minute per user) are limited in Redis, so the limits hold across server instances. All API traffic also has a general limit of 300 requests per minute, and socket votes are limited as described below.

**Role-based moderation**
Each subreddit has owners, moderators and limited moderators, and each role maps to a set of permissions: managing posts, users, settings or the moderator team. Authors can edit and delete their own posts and comments. Moderators with the post permission can remove content in their communities but can't rewrite it. The API returns the signed-in user's moderator roles at login, so the UI only offers edit and delete actions to people who are allowed to use them.

### Real-time

**Authenticated, rate-limited WebSockets**
Socket.IO connections are authenticated with the same JWT as the REST API. Voting over the socket requires a signed-in user and is rate-limited in Redis to one vote per user per post or comment every 3 seconds. Vote changes are pushed to every viewer instantly, and the app tracks how many signed-in users are viewing each subreddit, dropping users who haven't been seen for 60 seconds.

### Frontend

**Silent token refresh shared by HTTP and WebSockets**
An Axios interceptor catches expired access tokens, refreshes them once and retries the original request, and shows a notification when the user is rate limited. A Redux listener middleware watches the access token and reconnects the socket whenever it changes (login, refresh or logout), so real-time features always act as the current user.

**Direct-to-S3 image uploads**
Images are uploaded straight from the browser to S3 with presigned POST fields, with file size limits enforced on the server, so image data never passes through the API.

**Error, loading and empty states**
Pages tell a missing resource apart from a failed request and show a dedicated not-found or error page for each, with skeleton placeholders while data loads. All navigation goes through React Router, so the app never does a full page reload.

### Quality

**Checks in CI**
GitHub Actions runs ESLint, Prettier, a production build and the tests on every push, for both the frontend and the backend. The backend pipeline also type-checks in strict TypeScript mode and runs its tests against a pgvector PostgreSQL service container. The schema is built entirely from versioned migrations, with foreign keys and cascade rules that keep data consistent when users, posts or subreddits are deleted.

## Performance

A round of scalability work replaced offset pagination and per-request `COUNT(*)` queries with cursor pagination, added indexes that match each feed's sort order exactly, and rewrote post and subreddit search so they read only the rows a page needs. The before and after versions were benchmarked against the same database.

**Dataset:** 2M posts, 9.5M comments, 1M subreddits and 1M users. The largest subreddit has 1M posts, and the user whose page is benchmarked has 30,000 comments.

**Setup:** API and PostgreSQL 18 (default settings) on the same machine. Each request was sent one at a time with warm caches, 15 runs after 2 warm-up requests (5 runs for requests slower than 3 s). Each version was called exactly as its own frontend calls it: before with offsets and total counts, after with cursors. Deep pages were measured directly: the "after" version first followed the cursors to that page.

Median response time (p50):

| Endpoint | Before | After | Faster |
|---|---:|---:|---:|
| **Post search (newest first)** | | | |
| "post", which matches all 2M posts, page 1 | 2,000 ms | 23 ms | 87× |
| "post", page 50 | 1,935 ms | 19 ms | 101× |
| "post1234", ~100 matches | 4,525 ms | 29 ms | 158× |
| "reactjs", the name of the subreddit with 1M posts | 8,743 ms | 13 ms | 678× |
| "reactjs", page 50 | 8,835 ms | 17 ms | 529× |
| **Subreddit search** across 1M subreddits | 2,989 ms | 51 ms | 58× |
| **Home feed** (2M posts) | | | |
| New, page 1 | 970 ms | 3.5 ms | 277× |
| New, page 200 | 981 ms | 6.5 ms | 151× |
| Top, page 1 | 1,049 ms | 3.8 ms | 276× |
| Top, page 200 | 1,103 ms | 3.9 ms | 283× |
| **Subreddit feed** | | | |
| Subreddit with 1M posts, new, page 1 | 509 ms | 4.5 ms | 113× |
| Subreddit with 1M posts, new, page 200 | 418 ms | 5.0 ms | 84× |
| Subreddit with 1M posts, top, page 1 | 543 ms | 4.3 ms | 126× |
| Subreddit with 1M posts, top, page 200 | 661 ms | 3.5 ms | 189× |
| Typical subreddit (251 posts), new, page 1 | 8.0 ms | 3.9 ms | 2.1× |
| **User page** (30,000 comments) | | | |
| Posts, page 1 | 252 ms | 7.0 ms | 36× |
| Comments, new, page 1 | 47 ms | 13 ms | 3.6× |
| Comments, new, page 100 | 45 ms | 8.2 ms | 5.5× |
| Comments, top, page 1 | 50 ms | 9.2 ms | 5.4× |
| Comments, top, page 100 | 44 ms | 10 ms | 4.4× |
| Overview (posts and comments), page 1 | 407 ms | 7.6 ms | 54× |
| Overview, page 100 | 286 ms | 8.1 ms | 35× |
| **Post page** | | | |
| Post with 11,500 comments | 1,175 ms | 46 ms | 26× |
| Typical post (11 comments) | 350 ms | 5.6 ms | 62× |

What made the difference:

- **Feeds** used to count every matching post on each request, and offsets made deep pages read and discard all the rows before them. Now each page starts where the previous one ended, using an index in the feed's exact sort order, so page 200 costs the same as page 1.
- **Post search** used to run one query that combined text matching and subreddit-name matching with `OR`, plus a count of every match. Now text matches and subreddit matches are separate queries that each stop after one page of newest results, and they are merged in the API.
- **Subreddit search** uses a trigram GiST index ordered by similarity instead of scoring every subreddit.
- **The user overview** combines the newest posts and comments after reading only one page from each, instead of building the full list of a user's posts and comments.
- **The user's comments** are read from indexes in the order of each sort (new and top), so a page reads only its own rows instead of sorting every comment the user has written.
- **The post page** loads comments 20 at a time from an index on `comments.post_id`, instead of loading every comment with the post. Before, there was no index on that column, so even a post with 11 comments scanned the whole comments table.

## Features

**Users**
- Sign-up with mandatory email verification (hashed, expiring tokens, with resend)
- Login and logout, plus password recovery by email with 30-minute reset links
- Profile page with overview, posts and comments tabs, and an editable avatar, background image and introduction
- Hover cards that preview any user or subreddit without leaving the page

**Communities**
- Create, join, leave and search subreddits
- Owners and moderators can edit the icon, background image and description
- Three moderator roles (owner, moderator, limited moderator) with different permissions, shown on the subreddit page's moderator list and on each moderator's profile
- Live count of signed-in users viewing each subreddit
- Top communities leaderboard with week-over-week rank-change indicators

**Posts & comments**
- Create posts with images, then upvote and downvote them, with scores updating live for every viewer
- Uploaded images are moderated in the background, and posts only appear once their image passes
- Notifications when a post is approved or rejected, delivered on the next visit if the user is offline
- Authors can edit and delete their posts and comments, and moderators can remove them from their communities
- Feeds sorted by new or top, with infinite scrolling
- Nested comment threads with voting, replies and on-demand loading of deeper replies
- Deleted comments leave a placeholder so their replies stay in the thread

**Search**
- Semantic post search that matches meaning, not just keywords
- Typo-tolerant subreddit search, with subreddit suggestions in the search bar

**News**
- Trending headlines on the home page, automatically filtered for unsafe text and images

**Responsive UI** for mobile and desktop.

## Testing

The backend has unit tests and integration tests against PostgreSQL, and the frontend has React Testing Library tests. Backend tests use a separate test database and refuse to run if it points at the main database. See [Running the tests](#running-the-tests).

## Screenshots

### Homepage (mobile)
<img width="233" height="411" alt="Homepage on mobile" src="https://github.com/user-attachments/assets/37ee39c8-69e3-41c9-b505-bef79b0b862e" />

### Responsive layout
<img width="785" height="330" alt="Responsive homepage" src="https://github.com/user-attachments/assets/38550ff2-4667-4656-86a0-8419ff32f1c4" />


## Architecture

<img width="864" height="590" alt="Application architecture" src="https://github.com/user-attachments/assets/c2020191-b307-440e-b057-dbe1d3bcf377" />

## Database Diagram

<img width="1698" height="870" alt="Database diagram" src="https://github.com/user-attachments/assets/08b3d44f-6c62-40bb-980c-3b8ca49d1c03" />

## Local Development

Clone this repository and the [frontend repository](https://github.com/Anpes99/Reddit-Clone-Frontend) into the same parent directory. Both are needed to run the app:

```
parent-directory/
  Reddit-Clone-Backend/
  Reddit-Clone-Frontend/
```

### Quick start with Docker

API keys go in a `docker.env` file in the backend repository:

- [Voyage AI](https://www.voyageai.com/) (required, free): post embeddings for semantic search. Without this key, creating posts and searching posts sorted by "Top" fail. Searching by "New" still works.
- [NewsAPI](https://newsapi.org/) (optional, free): only used for the small news section below the header on the home page.
- [OpenAI](https://platform.openai.com/) (optional, the Moderation API is free): moderates the news section. Without this key, moderation fails closed and no news articles are shown.
- [Sightengine](https://sightengine.com/) (optional, free tier): moderates images in new posts. Without these keys, image moderation fails closed and posts with images are never shown. Posts without images aren't affected.

```bash
cd Reddit-Clone-Backend
cp docker.env.example docker.env
# Set VOYAGE_API_KEY (and optionally NEWS_API_KEY, OPENAI_API_KEY, SIGHTENGINE_API_USER and SIGHTENGINE_API_SECRET) in docker.env
docker compose up --build
```

This starts PostgreSQL (with pgvector) and Redis, runs the migrations once (`migrate` service), then starts the API (`app`), the image moderation worker (`worker`) and the scheduled jobs (`cron`), and serves the production build at `http://localhost:3001`. Sign-up verification and password reset emails are caught by Mailpit at `http://localhost:8025`. Image uploads also need S3 credentials in `docker.env`. Stop with `docker compose down` (add `-v` to also delete the database).

To fill the app with demo users, communities, posts, comments and votes, run this while it's up:

```bash
docker compose exec app npm run seed
```

Every demo user (`demo_user1` to `demo_user6`) logs in with the password `password`.

### Manual setup

#### Prerequisites

- Node.js and npm
- PostgreSQL with the `vector` and `pg_trgm` extensions available
- Redis

From the parent directory, create a local PostgreSQL database, then configure the backend:

```bash
cd Reddit-Clone-Backend
cp .env.example .env
```

In `Reddit-Clone-Backend/.env`, set `DATABASE_URI` to your local PostgreSQL connection string (for example, `postgres://USER:PASSWORD@localhost:5432/DB_NAME`), `REDIS_URI` to your Redis URL, and provide local values for `SECRET` and `REFRESH_SECRET`. Keep `.env` private; do not commit credentials. `TEST_DATABASE_URI` is only needed for backend tests and must point to a separately created test database. The `.env.example` file lists optional credentials for email, S3 uploads, news, image moderation, and search integrations; those features require their respective services and credentials.

Install dependencies, migrate the development database, and start the API:

```bash
cd Reddit-Clone-Backend
npm ci
npm run db:migrate:dev
npm run dev
```

The image moderation worker and the scheduled jobs run as separate processes. Start each in its own terminal from `Reddit-Clone-Backend` when you need them (image posts stay pending without the worker):

```bash
npm run dev:worker
npm run dev:cron
```

In another terminal, start the frontend:

```bash
cd Reddit-Clone-Frontend
npm ci
npm start
```

The frontend runs at `http://localhost:3000` and proxies API requests to the backend at `http://localhost:3001`.

### Running the tests

**Backend:** create a separate PostgreSQL test database and set `TEST_DATABASE_URI` in the backend `.env` to its connection string. Never point it at your development or production database. `npm test` runs the test-database safety check, applies migrations to that database, then runs the Jest suite:

```bash
cd Reddit-Clone-Backend
npm test
```

**Frontend:** no database or running backend needed:

```bash
cd Reddit-Clone-Frontend
npm test
```

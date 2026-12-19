<p align="center">
  <a href="https://peernest-six.vercel.app/"><img src="docs/images/peernest.svg" width="100%" alt="PeerNest — Find people to build with"></a>
</p>

<p align="center">
  <strong><a href="https://peernest-six.vercel.app/">Open PeerNest ↗</a></strong> &nbsp; · &nbsp;
  <a href="#product-tour">Product tour</a> &nbsp; · &nbsp;
  <a href="#inside-the-engine">Inside the engine</a> &nbsp; · &nbsp;
  <a href="#local-setup">Local setup</a> &nbsp; · &nbsp;
  <a href="server/README.md">API guide</a>
</p>

**PeerNest helps students find teammates by skill and availability.** Search the campus directory, post an opening for a project or hackathon, and manage replies in one inbox. Students can also find study partners and practice for placements.

We built PeerNest as a university data structures project. A C++17 worker handles three decisions behind the interface — who matches a search, which peers to recommend and which request to show first.

## Product tour

### 01 · Find a teammate

Imagine you need a React developer for a campus map. Select **React** in the [directory](https://peernest-six.vercel.app/students), filter for availability and open a profile to see what they want to work on. Add TypeScript and choose **All** to require both skills.

[![Directory with skill, availability and collaboration filters above six example student profiles](docs/images/students.png)](https://peernest-six.vercel.app/students)

### 02 · Post an opening and review replies

| [Requirements board](https://peernest-six.vercel.app/requirements) | [Request inbox](https://peernest-six.vercel.app/requests) |
| --- | --- |
| [![Example openings for a project, hackathon and study group](docs/images/requirements.png)](docs/images/requirements.png) | [![Collaboration inbox with requests sorted by priority](docs/images/requests.png)](docs/images/requests.png) |
| Describe the work, required skills, team size, deadline and priority. Students can respond with **I'm interested**. | The post owner sees incoming requests and can accept or reject them. Replies inherit the original post's priority. |

<sub>These screenshots use fictional profiles, posts and requests. Select an image to see more detail.</sub>

## Inside the engine

**How do two students match?** PeerNest looks up candidates who share a skill. Each shared skill adds 10 points and each shared interest adds 1. For example, a peer who shares Python, SQL and a hackathon interest scores **21**. A peer who shares Python and two interests scores **12**. Ties break by name, then student ID.

| Operation | C++ data structure | How it works |
| --- | --- | --- |
| Store profiles | [`vector` and `unordered_map`](engine/include/peernest/student_store.h) | The vector holds records. An ID index locates each record in constant time on average. |
| Search by skill | [Inverted index](engine/src/student_store.cpp) | Normalized skill names map to student IDs. Additional filters narrow the candidates. |
| Rank peers | [StudentStore](engine/src/student_store.cpp) | Shared skills and interests determine the score. |
| Order requests | [`priority_queue` and `queue`](engine/src/request_scheduler.cpp) | High priority goes first. Medium and low share one first-in, first-out queue. |

**Try the queue by hand.** If a low request arrives at 9:00, a medium at 9:05 and a high at 9:10, the inbox shows **high → low → medium**. High requests with the same priority keep their arrival order. Reading the list leaves the queues intact.

<details>
<summary><strong>View the architecture screen and follow a search through the code</strong></summary>

![PeerNest architecture screen explaining search and scheduling](docs/images/architecture.png)

1. The [React interface](src/routes) sends a request through the [typed API client](src/lib/api/endpoints.ts).
2. [Express](server/src/app.js) validates the input and reads the current records from [SQLite or PostgreSQL](server/src/db.js).
3. The [Node bridge](server/src/engine.js) sends a JSON line to a long-running [C++ worker](engine/server/protocol.cpp).
4. The worker rebuilds its indexes from that snapshot and returns the result. Persistent records stay in the database across restarts.

See the [engine guide](engine/README.md) for the implementation and [engine tests](engine/tests) for examples.

</details>

## Local setup

Use **Node.js 24**, CMake, Ninja and a C++17 compiler. On Windows, use a checkout path like `C:\Projects\PeerNest`. The current router plugin interprets `++` in a parent folder as a regular expression and can fail during builds.

### Windows toolchain

The toolchain is expected at `C:\msys64\ucrt64\bin` (GCC, CMake, Ninja, GDB). Node.js 20+ is also required.

In PowerShell, add the toolchain to PATH for the session:

```powershell
$env:PATH = "C:\msys64\ucrt64\bin;$env:PATH"
```

In VS Code, the workspace files `.vscode/settings.json` and `.vscode/tasks.json` already do this. Use **Terminal → Run Task** with:
`Engine: configure`, `Engine: build`, `Engine: test`, `Engine: run demo`, `Server: install`, `Server: test`, `Server: dev`.

### 1. Build and test the C++ engine

```bash
cmake -S engine -B engine/build -G Ninja -DCMAKE_BUILD_TYPE=Debug
cmake --build engine/build
ctest --test-dir engine/build --output-on-failure
./engine/build/peernest_demo        # Windows: engine\build\peernest_demo.exe
```

### 2. Run the API

```bash
cd server
npm ci
npm run build:engine   # builds the C++ worker via CMake
cp .env.example .env   # set JWT_SECRET etc.; never commit .env
npm run dev            # http://localhost:4000, routes under /api
```

Environment variables: `PORT`, `NODE_ENV`, `JWT_SECRET`, `DATABASE_PATH` (default `server/data/peernest.sqlite`, local SQLite mode), `DATABASE_URL` (PostgreSQL; overrides SQLite when set), `CORS_ORIGIN`, `PEERNEST_ENGINE_PATH`. See `server/README.md`.

### 3. Run the frontend

In another terminal at the repository root, install the frontend packages with Bun.

```bash
bun install --frozen-lockfile
cp .env.frontend.example .env.local
npm run dev
```

`.env.local` contains `VITE_PEERNEST_API_URL=http://localhost:4000/api`. The value must be the API origin followed by `/api`. If it is not set, the frontend shows clearly labelled sample previews and does not pretend to save anything.

## Tests

| Component | Command |
|---|---|
| C++ engine | `ctest --test-dir engine/build --output-on-failure` |
| API | `cd server && npm test` |
| Frontend | `npx vitest run` |

## Deployment

| Component | Hosted on | Source |
| --- | --- | --- |
| [Web app](https://peernest-six.vercel.app/) | Vercel | [React, TanStack Start and Tailwind](src/) |
| [API and worker health](https://peernest-api.onrender.com/api/health) | Render | [Express](server/) and [C++17](engine/) in one [Docker image](Dockerfile) |
| Student profiles, posts and requests | Neon PostgreSQL | [Database adapter](server/src/db.js) |

The first API request can take longer when the service is idle. A healthy response reports `ok` for both `api` and `engine`. Keep database credentials and JWT secrets on the server.

## Design trade-offs

- Rebuilding the indexes per request keeps the worker in sync with the database. Larger cohorts would benefit from incremental index updates.
- A continuous stream of urgent requests can delay the normal queue indefinitely.
- The PostgreSQL adapter tests use `pg-mem`. Run a separate integration check against a test database before changing the schema.
- Password reset and rate limiting are still open work. See the [roadmap](roadmap.md).

---

<p align="center"><a href="https://peernest-six.vercel.app/">Open PeerNest</a> &nbsp; · &nbsp; <a href="https://peernest-six.vercel.app/architecture">Explore the architecture</a></p>

### Optional enrollment reviews

Only mark a profile after checking current student status with consent and confirming
the same person controls the account. Use an in-person check or a university directory
and a live signed-in profile. Do not collect ID photos, roll numbers or documents.
Set PEERNEST_ENROLLMENT_REVIEWS on the API server only to a JSON array of records,
each containing id (the account UUID), name (exact display name) and checked
(the actual review day as YYYY-MM-DD in UTC). Restart the API after each change.
Remove records on request. The mark appears on matching profiles for 180 days
from the review date. It covers enrollment only. Empty configuration shows no marks.

// Express app. All routes are mounted under /api.
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import { z } from "zod";

const COLLAB = ["project", "hackathon", "study", "placement"];
const AVAIL = ["available", "limited", "busy"];
const LEVELS = ["beginner", "intermediate", "advanced"];

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const skillSchema = z.object({ name: z.string().trim().min(1).max(40), level: z.enum(LEVELS) });
const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(80),
  department: z.string().trim().min(1).max(80),
  year: z.coerce.number().int().min(1).max(6),
  skills: z.array(skillSchema).max(30).default([]),
  interests: z.array(z.enum(COLLAB)).max(4).optional(),
  availability: z.enum(AVAIL).optional(),
  bio: z.string().trim().max(500).optional(),
  hoursPerWeek: z.coerce.number().int().min(0).max(80).optional(),
});
const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(128) });
const searchSchema = z.object({
  q: z.string().trim().max(80).optional(),
  skills: z.string().max(500).optional(),
  mode: z.enum(["any", "all"]).optional(),
  department: z.string().trim().max(80).optional(),
  year: z.coerce.number().int().min(1).max(6).optional(),
  availability: z.enum(AVAIL).optional(),
  interest: z.enum(COLLAB).optional(),
});
const requirementSchema = z.object({
  title: z.string().trim().min(1).max(120),
  type: z.enum(COLLAB),
  description: z.string().trim().min(1).max(2000),
  requiredSkills: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  teamSize: z.coerce.number().int().min(1).max(20),
  deadline: z.string().trim().max(40).optional().nullable(),
  priority: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});
const sendRequestSchema = z.object({
  toStudentId: z.string().min(1).max(64),
  message: z.string().trim().max(1000).optional(),
  requirementId: z.string().min(1).max(64).optional(),
  priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
});
const respondSchema = z.object({ status: z.enum(["accepted", "rejected"]) });
const listRequestsSchema = z.object({
  status: z.enum(["pending", "accepted", "rejected"]).optional(),
  box: z.enum(["incoming", "outgoing"]).optional(),
});
const listRequirementsSchema = z.object({ mine: z.enum(["true", "false"]).optional() });

function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new HttpError(400, "validation_error", `${issue.path.join(".") || "body"}: ${issue.message}`);
  }
  return r.data;
}

// ---- row mappers (never include password_hash) ----
function toStudent(row, { includeEmail = false } = {}) {
  const s = {
    id: row.id,
    name: row.name,
    department: row.department,
    year: row.year,
    bio: row.bio ?? undefined,
    skills: JSON.parse(row.skills_json),
    interests: JSON.parse(row.interests_json),
    availability: row.availability,
    hoursPerWeek: row.hours_per_week ?? undefined,
  };
  if (includeEmail) s.email = row.email;
  return s;
}
// Shape sent to the C++ engine: skill names only.
const toEngineStudent = (row) => {
  const s = toStudent(row);
  return { ...s, skills: s.skills.map((k) => k.name), hoursPerWeek: s.hoursPerWeek ?? 0 };
};
function toRequirement(row) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    description: row.description,
    requiredSkills: JSON.parse(row.required_skills_json),
    teamSize: row.team_size,
    deadline: row.deadline ?? undefined,
    priority: row.priority,
    createdAt: row.created_at,
    owner: { id: row.owner_id, name: row.owner_name, department: row.owner_department },
  };
}
function toRequest(row, queue) {
  const r = {
    id: row.id,
    from: { id: row.from_id, name: row.from_name, department: row.from_department },
    to: { id: row.to_id, name: row.to_name, department: row.to_department },
    requirementTitle: row.title,
    requirementId: row.requirement_id ?? undefined,
    type: row.type,
    message: row.message ?? undefined,
    status: row.status,
    priority: row.priority,
    createdAt: row.created_at,
  };
  if (queue) r.queue = queue;
  return r;
}

// Optional owner review, tied to a stable account and the name seen at review.
export function enrollmentLookup(raw, now = Date.now) {
  let records;
  try { records = JSON.parse(raw || "[]"); } catch { records = []; }
  const entries = new Map();
  if (Array.isArray(records)) {
    for (const record of records) {
      if (typeof record?.id !== "string" || !record.id || !record.name ||
          !/^\d{4}-\d{2}-\d{2}$/.test(record.checked)) continue;
      const start = Date.parse(record.checked + "T00:00:00Z");
      if (!Number.isFinite(start) || new Date(start).toISOString().slice(0,10) !== record.checked) continue;
      entries.set(record.id, { name:record.name, start, checked:record.checked });
    }
  }
  return row => {
    const entry = entries.get(row.id);
    if (!entry || entry.name !== row.name) return undefined;
    const age = now() - entry.start;
    return age >= 0 && age < 180 * 86400000 ? entry.checked : undefined;
  };
}

export function createApp({ db, engine, config }) {
  const enrollment = enrollmentLookup(process.env.PEERNEST_ENROLLMENT_REVIEWS);
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)),
      methods: ["GET", "POST", "PATCH", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  // All storage goes through the async repository from db.js (SQLite or PostgreSQL).
  const signToken = (id) => jwt.sign({ sub: id }, config.jwtSecret, { algorithm: "HS256", expiresIn: "7d" });

  async function auth(req, _res, next) {
    const header = req.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return next(new HttpError(401, "unauthorized", "Missing bearer token"));
    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
    } catch {
      return next(new HttpError(401, "unauthorized", "Invalid or expired token"));
    }
    try {
      const row = await db.findStudentById(payload.sub);
      if (!row) return next(new HttpError(401, "unauthorized", "Account no longer exists"));
      req.me = row;
      next();
    } catch (err) {
      next(err); // database failure -> 500, not a misleading 401
    }
  }

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const api = express.Router();

  // ---- health ----
  api.get("/health", wrap(async (_req, res) => {
    let engineOk = false;
    try {
      engineOk = (await engine.call({ action: "ping" })) === "pong";
    } catch {
      engineOk = false;
    }
    res.status(engineOk ? 200 : 503).json({ api: "ok", engine: engineOk ? "ok" : "unavailable" });
  }));

  // ---- auth ----
  api.post("/auth/register", wrap(async (req, res) => {
    const body = parse(registerSchema, req.body);
    if (await db.findStudentByEmail(body.email)) throw new HttpError(409, "email_taken", "An account with this email already exists");
    const row = {
      id: crypto.randomUUID(),
      name: body.name,
      email: body.email,
      password_hash: await bcrypt.hash(body.password, 10),
      department: body.department,
      year: body.year,
      bio: body.bio ?? null,
      availability: body.availability ?? "available",
      hours_per_week: body.hoursPerWeek ?? null,
      skills_json: JSON.stringify(body.skills),
      interests_json: JSON.stringify(body.interests ?? []),
      created_at: new Date().toISOString(),
    };
    await db.insertStudent(row);
    res.status(201).json({ token: signToken(row.id), student: toStudent(row, { includeEmail: true }) });
  }));

  api.post("/auth/login", wrap(async (req, res) => {
    const body = parse(loginSchema, req.body);
    const row = await db.findStudentByEmail(body.email);
    const ok = row ? await bcrypt.compare(body.password, row.password_hash) : false;
    if (!row || !ok) throw new HttpError(401, "invalid_credentials", "Email or password is incorrect");
    res.json({ token: signToken(row.id), student: toStudent(row, { includeEmail: true }) });
  }));

  api.get("/auth/me", auth, (req, res) => res.json(toStudent(req.me, { includeEmail: true })));

  // ---- students (search and recommendations run in C++) ----
  // Only participants of an accepted request can read or write its room.
  async function room(req) {
    const r = await db.findRequestById(req.params.id);
    const user = req.me.id;
    if (!r || r.status !== "accepted" || ![r.from_id,r.to_id].includes(user) ||
        (await db.hidden(user)).has(r.from_id===user?r.to_id:r.from_id))
      throw new HttpError(404,"unavailable","Workspace unavailable");
    return r.id;
  }
  api.get("/endorsements/:id",auth,wrap(async(req,res)=>{
    if((await db.hidden(req.me.id)).has(req.params.id)) throw new HttpError(404,"unavailable","Profile unavailable");
    res.json(await db.endorsements(req.params.id,req.me.id));
  }));
  api.post("/rooms/:id/endorse",auth,wrap(async(req,res)=>{
    const row=await db.findRequestById(await room(req));
    const {on}=parse(z.object({on:z.boolean()}),req.body);
    const target=row.from_id===req.me.id?row.to_id:row.from_id;
    await db.endorse(req.me.id,target,on);
    res.status(204).end();
  }));

  // A wake-up carries no message data. Recheck permissions before reading.
  const waiting = new Map();
  api.get("/rooms/:id/changes",auth,wrap(async(req,res)=>{
    const id = await room(req);
    res.set("Cache-Control","no-store");
    const cursor = String(req.query.after ?? "");
    const readers = waiting.get(id) ?? new Set();
    if(readers.size>=8) throw new HttpError(429,"busy","Too many room tabs");
    waiting.set(id,readers);
    let wake;
    const changed = new Promise(resolve=>{wake=resolve;});
    readers.add(wake);
    res.once("close",wake);
    const timer = setTimeout(wake,20000);
    try {
      const latest = (await db.history(id)).at(-1)?.id ?? "";
      if(latest===cursor && !res.destroyed) await changed;
    } finally {
      clearTimeout(timer);
      res.off("close",wake);
      readers.delete(wake);
      if(!readers.size) waiting.delete(id);
    }
    if(!res.destroyed) res.json(await db.history(await room(req)));
  }));
  api.get("/rooms/:id",auth,wrap(async(req,res)=>{
    res.set("Cache-Control","no-store").json(await db.history(await room(req)));
  }));
  api.post("/rooms/:id",auth,wrap(async(req,res)=>{
    const id=await room(req);
    const {body}=parse(z.object({body:z.string().trim().min(1).max(800)}),req.body);
    await db.post(crypto.randomUUID(),id,req.me.id,body);
    for (const wake of waiting.get(id) ?? []) wake();
    res.status(204).end();
  }));
  api.get("/blocks",auth,wrap(async(req,res)=>{
    res.json((await db.blocks(req.me.id)).map(r=>r.target));
  }));
  api.post("/safety/:id",auth,wrap(async(req,res)=>{
    const target=req.params.id;
    if(target===req.me.id || !await db.findStudentById(target))
      throw new HttpError(404,"not_found","Student unavailable");
    const data=parse(z.discriminatedUnion("action",[
      z.object({action:z.literal("report"),reason:z.string().trim().min(3).max(500)}),
      z.object({action:z.literal("block")}),z.object({action:z.literal("unblock")})
    ]),req.body);
    if(data.action==="report")await db.report(req.me.id,target,data.reason);
    else await db.block(req.me.id,target,data.action==="block");
    res.status(204).end();
  }));


  api.get("/students", auth, wrap(async (req, res) => {
    const f = parse(searchSchema, req.query);
    const hidden = await db.hidden(req.me.id);
    const rows = (await db.listStudents()).filter(r=>!hidden.has(r.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const result = await engine.call({
      action: "searchStudents",
      students: rows.map(toEngineStudent),
      filters: {
        q: f.q,
        skills: f.skills ? f.skills.split(",").map((s) => s.trim()).filter(Boolean) : [],
        mode: f.mode ?? "any",
        department: f.department,
        year: f.year,
        availability: f.availability,
        interest: f.interest,
      },
    });
    // Keep the engine's order; re-attach full records (with skill levels) from SQLite.
    res.json(result.map((s) => byId.get(s.id)).filter(Boolean).map((r) => toStudent(r)));
  }));

  // Must be registered before /students/:id
  api.get("/students/me/recommendations", auth, wrap(async (req, res) => {
    const hidden = await db.hidden(req.me.id);
    const rows = (await db.listStudents()).filter(r=>!hidden.has(r.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const result = await engine.call({
      action: "recommendStudents",
      students: rows.map(toEngineStudent),
      studentId: req.me.id,
      limit: 10,
    });
    res.json(
      result
        .filter((r) => byId.has(r.student.id))
        .map((r) => ({ student: toStudent(byId.get(r.student.id)), matchScore: r.score, sharedSkills: r.sharedSkills })),
    );
  }));

  api.get("/students/:id", auth, wrap(async (req, res) => {
    const row = (await db.hidden(req.me.id)).has(req.params.id) ? null : await db.findStudentById(req.params.id);
    if (!row) throw new HttpError(404, "not_found", "Student not found");
    res.json({ ...toStudent(row), enrollmentChecked: enrollment(row) }); // no email for profile views
  }));

  // ---- requirements ----
  api.get("/requirements", auth, wrap(async (req, res) => {
    const { mine } = parse(listRequirementsSchema, req.query);
    const rows = await db.listRequirements(mine === "true" ? req.me.id : null);
    const hidden = await db.hidden(req.me.id);
    res.json(rows.filter(r=>!hidden.has(r.owner_id)).map(toRequirement));
  }));

  api.post("/requirements", auth, wrap(async (req, res) => {
    const body = parse(requirementSchema, req.body);
    const row = {
      id: crypto.randomUUID(),
      owner_id: req.me.id,
      title: body.title,
      type: body.type,
      description: body.description,
      required_skills_json: JSON.stringify(body.requiredSkills),
      team_size: body.teamSize,
      deadline: body.deadline || null,
      priority: body.priority,
      created_at: new Date().toISOString(),
    };
    await db.insertRequirement(row);
    res.status(201).json(toRequirement({ ...row, owner_name: req.me.name, owner_department: req.me.department }));
  }));

  // ---- requests ----
  api.get("/requests", auth, wrap(async (req, res) => {
    const { status, box } = parse(listRequestsSchema, req.query);
    const direction = box === "outgoing" ? "outgoing" : "incoming";
    const out = [];
    if (!status || status === "pending") {
      const rows = await db.listRequests(req.me.id, direction, "pending"); // ascending sequence = arrival order
      const byId = new Map(rows.map((r) => [r.id, r]));
      const ordered = await engine.call({
        action: "orderRequests",
        requests: rows.map((r) => ({
          id: r.id,
          fromStudentId: r.from_id,
          toStudentId: r.to_id,
          title: r.title,
          message: r.message ?? "",
          priority: r.priority,
        })),
      });
      for (const o of ordered) if (byId.has(o.id)) out.push(toRequest(byId.get(o.id), o.queue));
    }
    for (const s of ["accepted", "rejected"]) {
      if (!status || status === s) out.push(...(await db.listRequests(req.me.id, direction, s)).map((r) => toRequest(r)));
    }
    const hidden = await db.hidden(req.me.id);
    res.json(out.filter(r=>!hidden.has(r.from.id)&&!hidden.has(r.to.id)));
  }));

  api.post("/requests", auth, wrap(async (req, res) => {
    const body = parse(sendRequestSchema, req.body);
    if ((await db.hidden(req.me.id)).has(body.toStudentId)) throw new HttpError(404,"not_found","Target unavailable");
    if (body.toStudentId === req.me.id) throw new HttpError(400, "invalid_target", "You cannot send a request to yourself");
    if (!(await db.findStudentById(body.toStudentId))) throw new HttpError(404, "not_found", "Target student not found");
    let title = "Collaboration request";
    let type = "project";
    let priority = body.priority ?? 2;
    let requirementId = null;
    if (body.requirementId) {
      const reqRow = await db.findRequirementById(body.requirementId);
      if (!reqRow || reqRow.owner_id !== body.toStudentId) throw new HttpError(404, "not_found", "Requirement not found for this recipient");
      // Linked requests always inherit persisted metadata; reject conflicting client priority.
      if (body.priority !== undefined && body.priority !== reqRow.priority) {
        throw new HttpError(400, "priority_conflict", "Priority is determined by the saved requirement");
      }
      title = reqRow.title;
      type = reqRow.type;
      priority = reqRow.priority;
      requirementId = reqRow.id;
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const created = await db.insertRequest({
      id,
      from_id: req.me.id,
      to_id: body.toStudentId,
      requirement_id: requirementId,
      title,
      type,
      message: body.message || null,
      priority,
      status: "pending",
      created_at: now,
      updated_at: now,
    });
    res.status(201).json(toRequest(created));
  }));

  api.patch("/requests/:id", auth, wrap(async (req, res) => {
    const { status } = parse(respondSchema, req.body);
    const existing = await db.findRequestById(req.params.id);
    if(existing && (await db.hidden(req.me.id)).has(existing.from_id))throw new HttpError(404,"not_found","Request unavailable");
    // Atomic: the repository only updates when the caller is the recipient AND the request is pending.
    const r = await db.resolveRequest(req.params.id, req.me.id, status);
    if (r.result === "not_found") throw new HttpError(404, "not_found", "Request not found");
    if (r.result === "forbidden") throw new HttpError(403, "forbidden", "Only the recipient can respond to this request");
    if (r.result === "already_resolved") throw new HttpError(409, "already_resolved", `Request is already ${r.status}`);
    res.json(toRequest(await db.findRequestDetails(req.params.id)));
  }));

  app.use("/api", api);

  app.use((_req, _res, next) => next(new HttpError(404, "not_found", "Route not found")));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: { code: "invalid_json", message: "Malformed JSON body" } });
    if (err?.name === "EngineError" || err?.constructor?.name === "EngineError") {
      console.error("[engine]", err.message);
      return res.status(503).json({ error: { code: "engine_unavailable", message: "The C++ engine is unavailable" } });
    }
    console.error(err);
    res.status(500).json({ error: { code: "internal_error", message: "Unexpected server error" } });
  });

  return app;
}

// Both repositories provide bound query helpers. A room is one accepted request.
export const roomSchema = [
  "CREATE TABLE IF NOT EXISTS campus_endorsements (actor TEXT REFERENCES students(id), target TEXT REFERENCES students(id), PRIMARY KEY(actor,target))",
  "CREATE TABLE IF NOT EXISTS room_posts (id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE, author TEXT NOT NULL REFERENCES students(id), body TEXT NOT NULL, created TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS room_history ON room_posts(room, created)",
  "CREATE TABLE IF NOT EXISTS campus_blocks (actor TEXT REFERENCES students(id), target TEXT REFERENCES students(id), PRIMARY KEY(actor,target))",
  "CREATE TABLE IF NOT EXISTS campus_reports (actor TEXT REFERENCES students(id), target TEXT REFERENCES students(id), reason TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(actor,target))",
];

export function roomRepo(read, write) {
  return {
    endorse: (actor, target, on) =>
      write(
        on
          ? "INSERT INTO campus_endorsements(actor,target) VALUES (?,?) ON CONFLICT DO NOTHING"
          : "DELETE FROM campus_endorsements WHERE actor=? AND target=?",
        [actor, target],
      ),
    endorsements: async (target, actor) => {
      const [r] = await read("SELECT COUNT(*) AS total FROM campus_endorsements WHERE target=?", [
        target,
      ]);
      return {
        count: Number(r.total),
        mine:
          (
            await read("SELECT actor FROM campus_endorsements WHERE target=? AND actor=?", [
              target,
              actor,
            ])
          ).length > 0,
      };
    },
    hidden: async (id) =>
      new Set(
        (
          await read("SELECT actor,target FROM campus_blocks WHERE actor=? OR target=?", [id, id])
        ).map((r) => (r.actor === id ? r.target : r.actor)),
      ),
    blocks: (id) => read("SELECT target FROM campus_blocks WHERE actor=?", [id]),
    block: (id, target, on) =>
      write(
        on
          ? "INSERT INTO campus_blocks(actor,target) VALUES (?,?) ON CONFLICT DO NOTHING"
          : "DELETE FROM campus_blocks WHERE actor=? AND target=?",
        [id, target],
      ),
    report: (id, target, reason) =>
      write(
        "INSERT INTO campus_reports(actor,target,reason,created) VALUES (?,?,?,?) ON CONFLICT(actor,target) DO UPDATE SET reason=excluded.reason,created=excluded.created",
        [id, target, reason, new Date().toISOString()],
      ),
    history: async (room) =>
      (
        await read(
          "SELECT id,author,body,created FROM room_posts WHERE room=? ORDER BY created DESC,id DESC LIMIT 50",
          [room],
        )
      ).reverse(),
    post: (id, room, author, body) =>
      write("INSERT INTO room_posts(id,room,author,body,created) VALUES (?,?,?,?,?)", [
        id,
        room,
        author,
        body,
        new Date().toISOString(),
      ]),
  };
}

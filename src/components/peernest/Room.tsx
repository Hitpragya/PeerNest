import { useEffect, useState, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { rooms } from "@/lib/api/rooms";
import { Button } from "@/components/ui/button";

export function Safety({ id }: { id: string }) {
  const qc = useQueryClient();
  async function act(action: "block" | "report") {
    const reason =
      action === "report"
        ? window
            .prompt(
              "Describe the issue for the site owner (3–500 characters). Do not include private details.",
            )
            ?.trim()
        : undefined;
    if (action === "report" && (!reason || reason.length < 3 || reason.length > 500)) return;
    if (
      action === "block" &&
      !confirm(
        "Hide this person from results and prevent contact in both directions? You can undo this in the directory.",
      )
    )
      return;
    try {
      await rooms.safety(id, action, reason);
      toast.success(action === "block" ? "Blocked" : "Report saved for review");
      if (action === "block") await qc.resetQueries();
    } catch {
      toast.error("Action failed. Please retry.");
    }
  }
  return (
    <div className="flex gap-4 py-2 text-sm">
      <button onClick={() => act("report")}>Report</button>
      <button onClick={() => act("block")}>Block</button>
    </div>
  );
}
export function Blocks() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["blocks"], queryFn: rooms.blocked, retry: false });
  return list.data?.length ? (
    <details className="my-4">
      <summary>Blocked accounts ({list.data.length})</summary>
      {list.data.map((id) => (
        <button
          key={id}
          className="block p-2 underline"
          onClick={async () => {
            try {
              await rooms.safety(id, "unblock");
              await qc.resetQueries();
            } catch {
              toast.error("Could not unblock");
            }
          }}
        >
          Unblock account ending {id.slice(-8)}
        </button>
      ))}
    </details>
  ) : null;
}
export function Room({ id, peer, name }: { id: string; peer: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [draft, edit] = useState("");
  const [sending, setSending] = useState(false);
  const last = useRef<string | undefined>(undefined);
  const history = useQuery({
    queryKey: ["room", id],
    queryFn: () => rooms.history(id),
    enabled: open,
    retry: false,
    refetchInterval: open ? 10000 : false,
    gcTime: 0,
  });
  const votes = useQuery({
    queryKey: ["votes", peer],
    queryFn: () => rooms.votes(peer),
    enabled: open,
    retry: false,
  });
  const newest = history.data?.at(-1);
  useEffect(() => {
    if (newest && last.current && last.current !== newest.id && newest.author === peer)
      toast("New message from " + name);
    last.current = newest?.id;
  }, [newest, peer, name]);
  return (
    <details className="mt-3 border-t pt-3" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold text-primary">Shared workspace</summary>
      {open && (
        <>
          <p className="my-2 text-xs text-muted-foreground">
            Latest 50 messages · refreshes every 10 seconds while open
          </p>
          {history.isError ? (
            <p role="alert">Room unavailable. Check your connection or access.</p>
          ) : (
            <>
              <ol role="log" className="max-h-72 space-y-2 overflow-auto">
                {history.data?.map((p) => (
                  <li
                    key={p.id}
                    className="rounded-lg bg-muted p-3 text-sm [overflow-wrap:anywhere]"
                  >
                    <b>{peer === p.author ? name : "You"}</b> ·{" "}
                    {new Date(p.created).toLocaleString()}
                    <p className="whitespace-pre-wrap">{p.body}</p>
                  </li>
                ))}
              </ol>
              <form
                className="mt-2 flex flex-wrap gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (sending || !draft.trim()) return;
                  setSending(true);
                  try {
                    await rooms.send(id, draft.trim());
                    edit("");
                    await history.refetch();
                  } catch {
                    toast.error("Message could not be confirmed. Check the room before retrying.");
                  } finally {
                    setSending(false);
                  }
                }}
              >
                <textarea
                  disabled={sending}
                  aria-label="Message"
                  className="w-full rounded-lg border bg-background p-3"
                  maxLength={800}
                  value={draft}
                  onChange={(e) => edit(e.target.value)}
                  placeholder="Share a task, question or progress update"
                />
                <Button disabled={sending || !draft.trim() || !history.data}>Send</Button>
              </form>
            </>
          )}
          {votes.data && !history.isError && (
            <button
              className="py-3 font-semibold text-primary"
              onClick={async () => {
                try {
                  await rooms.vote(id, !votes.data?.mine);
                  await votes.refetch();
                } catch {
                  toast.error("Endorsement failed");
                }
              }}
            >
              {votes.data.mine ? "Remove endorsement" : "Endorse collaborator"} · {votes.data.count}
            </button>
          )}
          <Safety id={peer} />
        </>
      )}
    </details>
  );
}

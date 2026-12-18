import { useQuery } from "@tanstack/react-query";
import { rooms } from "@/lib/api/rooms";
export function Endorsements({ id }: { id: string }) {
  const votes = useQuery({ queryKey: ["votes", id], queryFn: () => rooms.votes(id), retry: false });
  return votes.data ? (
    <p className="mt-4 text-sm">
      {votes.data.count} collaborator endorsement{votes.data.count === 1 ? "" : "s"}
    </p>
  ) : null;
}

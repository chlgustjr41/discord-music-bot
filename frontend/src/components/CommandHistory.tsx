import { useState, useEffect } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import {
  deleteCommands,
  fetchCommands,
  type MemberAccess,
  type MemberProblem,
} from "../lib/memberAccess";
import type { CommandHistoryEntry } from "../types";
import { MembersOnly, SectionStatus } from "./MembersOnly";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ResizableList } from "./ResizableList";
import {
  Terminal,
  ChevronDown,
  RotateCcw,
  Clock,
  Check,
  Trash2,
  Mic,
} from "lucide-react";

// The bot answers from memory unless a command was run since.
const REFRESH_MS = 10_000;

interface Props {
  serverId: string;
  /** Where the bot serves it to members; null when it cannot. */
  membersUrl: string | null;
}

/** Who ran which command, for members of the server. */
export function CommandHistory({ serverId, membersUrl }: Props) {
  const [expanded, setExpanded] = useState(false);

  return (
    <Card>
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <CardHeader className="pb-3">
          <CollapsibleTrigger className="flex w-full items-center gap-2">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Terminal className="h-4 w-4" />
              Command History
            </CardTitle>
            <ChevronDown
              className={`ml-auto h-4 w-4 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
            />
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-2 pt-0">
            <MembersOnly url={membersUrl} serverId={serverId} what="the command history">
              {(access) => <Commands access={access} />}
            </MembersOnly>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

function Commands({ access }: { access: MemberAccess }) {
  const { url, serverId, token } = access;
  const [commands, setCommands] = useState<CommandHistoryEntry[]>();
  const [problem, setProblem] = useState<MemberProblem | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Bumped after deleting: ask again now rather than at the next turn.
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      const answer = await fetchCommands({ url, serverId, token }, abort.signal);
      if (abort.signal.aborted) return;
      if ("problem" in answer) {
        setProblem(answer.problem);
      } else {
        setCommands(answer.commands);
        setProblem(null);
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [url, serverId, token, asked]);

  const retrigger = async (cmd: CommandHistoryEntry) => {
    await updateDoc(doc(db, "servers", serverId), {
      retriggerCommand: {
        command: cmd.command,
        args: cmd.args,
        triggeredAt: new Date().toISOString(),
      },
    });
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    const ids = (commands ?? []).map((c) => c.id);
    setSelected(new Set(selected.size === ids.length ? [] : ids));
  };

  const remove = async (which: string[] | "all") => {
    setProblem(await deleteCommands(access, which));
    setSelected(new Set());
    setAsked((n) => n + 1);
  };

  const formatTime = (at: number) =>
    at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";

  const formatCommand = (cmd: CommandHistoryEntry) => {
    const prefix = `j!${cmd.command}`;
    return cmd.args ? `${prefix} ${cmd.args}` : prefix;
  };

  const retriggerable = new Set([
    "play",
    "skip",
    "pause",
    "resume",
    "loop",
    "volume",
  ]);

  // Someone who has left the server stops seeing what was there, too.
  if (!commands || problem === "not-a-member") return <SectionStatus problem={problem} />;
  const list = commands.length === 0 ? (
    <div className="flex flex-col items-center justify-center py-4 text-muted-foreground">
      <Clock className="mb-1 h-6 w-6" />
      <p className="text-sm">No commands yet.</p>
    </div>
  ) : (
    <>
      {/* Toolbar */}
      <div className="flex items-center gap-2 flex-wrap">
        <Button size="sm" variant="outline" onClick={selectAll}>
          {selected.size === commands.length
            ? "Deselect All"
            : "Select All"}
        </Button>
        {selected.size > 0 && (
          <>
            <Badge variant="secondary">
              {selected.size} selected
            </Badge>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              onClick={() => void remove(commands.map((c) => c.id).filter((id) => selected.has(id)))}
            >
              <Trash2 className="mr-1 h-3 w-3" />
              Delete
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto text-destructive hover:text-destructive"
          onClick={() => void remove("all")}
        >
          <Trash2 className="mr-1 h-3 w-3" />
          Clear All
        </Button>
      </div>

      <ResizableList defaultHeight={288} minHeight={100}>
        <ul className="space-y-1">
          {commands.map((cmd) => {
            const isSelected = selected.has(cmd.id);
            return (
              <li
                key={cmd.id}
                onClick={() => toggleSelect(cmd.id)}
                className={`flex items-center gap-2 rounded-md p-2 cursor-pointer transition-colors ${
                  isSelected
                    ? "bg-primary/10 border border-primary/30"
                    : "hover:bg-muted/50"
                }`}
              >
                <div
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/30"
                  }`}
                >
                  {isSelected && <Check className="h-3 w-3" />}
                </div>
                <div className="flex-1 min-w-0">
                  {cmd.source === "voice" ? (
                    <div className="flex min-w-0 flex-col gap-0.5 text-sm font-mono">
                      <span className="flex items-center gap-1.5">
                        <Mic className="h-3 w-3 shrink-0 text-primary" />
                        <Badge
                          variant="outline"
                          className="px-1 py-0 text-[10px]"
                        >
                          Voice
                        </Badge>
                        <span className="truncate italic">
                          &quot;{cmd.transcript}&quot;
                        </span>
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        → {formatCommand(cmd)}
                      </span>
                    </div>
                  ) : (
                    <p className="truncate text-sm font-mono">
                      {formatCommand(cmd)}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {cmd.user}
                    {cmd.callCount > 1 && ` · ${cmd.callCount}x`}
                    {" · "}
                    {formatTime(cmd.timestamp)}
                  </p>
                </div>
                {retriggerable.has(cmd.command) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      retrigger(cmd);
                    }}
                    title="Re-run this command"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </ResizableList>
    </>
  );
  return (
    <div className="space-y-2">
      {problem && <SectionStatus problem={problem} />}
      {list}
    </div>
  );
}

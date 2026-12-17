import type { ChatData, ChatOpen } from "@/data/types";
import { T } from "@/lib/tones";
import { Eyebrow, NotConnected, Pill, Section, SectionHeader } from "@/components/ui/primitives";
import { SupportTeamCard } from "./SupportSection";

/** Most open chats listed before "+N more". */
const MAX_LIST = 8;

function state(c: ChatOpen): { color: string; text: string } {
  if (c.older) return { color: "#6B7480", text: `Open since ${c.opened.replace(/ ago$/, "")} · older backlog` };
  if (c.late) return { color: T.red.fg, text: `Opened ${c.opened} · no reply yet` };
  if (c.noReply) return { color: T.amber.fg, text: `Opened ${c.opened} · not answered yet` };
  return { color: T.blue.fg, text: `Opened ${c.opened} · replied, still open` };
}

function OpenChats({ chats, target }: { chats: ChatOpen[]; target?: string }) {
  // Old backlog never counts as waiting (snapshots saved before this rule may still mark it late).
  const isLate = (c: ChatOpen) => c.late && !c.older;
  const late = chats.filter(isLate).length;
  const title = chats.length ? `${chats.length} open · ${late ? `${late} waiting` : "nobody waiting"}` : "No open chats";
  const shown = chats.slice(0, MAX_LIST);
  return (
    <div className="glass flex flex-col gap-3 p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <Eyebrow color="#8A939D">Open chats</Eyebrow>
          <span className="text-[16px] font-bold">{title}</span>
        </div>
        <Pill tone={late ? "red" : chats.length ? "blue" : "mint"}>{late ? `No reply after ${target ?? "1h"}` : `${chats.length} open`}</Pill>
      </div>
      {shown.length === 0 ? (
        <p className="m-0 text-[13px] leading-[1.55] text-muted">Every YamaMi chat from the last 30 days has been resolved.</p>
      ) : (
        <div className="flex flex-col">
          {shown.map((c) => {
            const st = state(c);
            return (
              <div key={c.id} className="flex items-center gap-3 border-b border-white/6 py-[11px] last:border-b-0">
                <span className="size-2 flex-none rounded-full" style={{ background: st.color, boxShadow: isLate(c) ? `0 0 10px ${st.color}` : undefined }} />
                <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                  <span className="truncate text-[13.5px] font-semibold">{c.channel}</span>
                  <span className="text-[11.5px] leading-[1.35]" style={{ color: isLate(c) ? T.red.fg : "#8A939D" }}>{st.text}</span>
                </div>
                <span className="hidden flex-none text-right text-[12px] sm:block" style={{ color: c.owner ? "#C9D0D6" : T.amber.fg }}>
                  {c.owner ?? "No owner"}
                </span>
                {c.url ? (
                  <a href={c.url} target="_blank" rel="noreferrer" className="btn-link flex-none">
                    Open ↗
                  </a>
                ) : null}
              </div>
            );
          })}
          {chats.length > MAX_LIST && <span className="pt-2.5 font-mono text-[11px] text-dim">+{chats.length - MAX_LIST} more open in Freshchat</span>}
        </div>
      )}
    </div>
  );
}

function Volume({ chat }: { chat: ChatData }) {
  const channels = chat.channels ?? [];
  const daily = chat.daily ?? [];
  const top = Math.max(1, ...channels.map((c) => c.chats));
  const peak = Math.max(1, ...daily.map((d) => d.n));
  return (
    <div className="glass flex flex-col gap-6 p-5">
      <div className="flex flex-col gap-1.5">
        <Eyebrow color="#8A939D">Chats · last 30 days</Eyebrow>
        <span className="text-[16px] font-bold">
          {chat.total30 ?? 0} {chat.total30 === 1 ? "chat" : "chats"}
        </span>
      </div>
      <div className="flex flex-col gap-3">
        <Eyebrow>By channel</Eyebrow>
        {channels.length === 0 && <span className="text-[13px] text-muted">No chats yet.</span>}
        {channels.map((c) => (
          <div key={c.name} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-[13px] text-fg-2">{c.name}</span>
              <span className="flex-none font-mono text-[12px] text-fg-3">
                {c.chats}
                {c.open ? <span style={{ color: T.amber.fg }}> · {c.open} open</span> : null}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/7">
              <div className="h-full rounded-full" style={{ width: `${Math.round((c.chats / top) * 100)}%`, background: T.blue.fg, boxShadow: `0 0 12px -2px ${T.blue.fg}` }} />
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex justify-between">
          <Eyebrow>New chats, by day</Eyebrow>
          <span className="font-mono text-[10.5px] text-dim">14 days</span>
        </div>
        <div className="flex h-[52px] items-end gap-1.5 border-b border-white/8">
          {daily.map((d) =>
            d.n ? (
              <div
                key={d.date}
                title={`${d.date}: ${d.n} new`}
                className="flex-1 rounded-[4px_4px_1px_1px]"
                style={{ height: Math.max(6, Math.round((d.n / peak) * 52)), background: T.mint.fg, boxShadow: `0 0 14px -4px ${T.mint.fg}` }}
              />
            ) : (
              <div key={d.date} title={`${d.date}: none`} className="h-1 flex-1 rounded-[4px_4px_1px_1px] bg-white/12" />
            ),
          )}
        </div>
        <div className="flex gap-1.5">
          {daily.map((d) => (
            <span key={d.date} className="flex-1 text-center font-mono text-[10px] text-dim">
              {d.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** "YamaMi chat" (Freshchat): who is waiting, where chats come from, who answers. */
export function ChatSection({ chat, num }: { chat: ChatData; num: string }) {
  return (
    <Section id="a-chat">
      <SectionHeader num={num} title={chat.label} meta={`Freshchat · last 30 days · is every customer getting an answer?${chat.synced ? ` · as of ${chat.synced}` : ""}`} />
      {chat.state !== "live" ? (
        <NotConnected label={chat.state === "pending" ? "Preparing" : "Retrying"} text={chat.message ?? ""} />
      ) : (
        <>
          {chat.summary && (
            <p className="m-0 max-w-[80ch] text-[14.5px] leading-[1.6] text-pretty text-muted">
              <strong className="font-semibold" style={{ color: T[chat.summary.tone].fg }}>{chat.summary.lead}</strong> {chat.summary.text}
            </p>
          )}
          {chat.open ? (
            <div className="grid gap-5" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,340px),1fr))" }}>
              <OpenChats chats={chat.open} target={chat.target} />
              <Volume chat={chat} />
            </div>
          ) : (
            // Snapshot saved before these lists existed: say so rather than show zeros.
            <NotConnected label="Updating" text="The list of open chats and the channel charts will show after the next Freshchat refresh (within 15 minutes)." />
          )}
          {chat.team && <SupportTeamCard tm={{ ...chat.team, label: "Who is answering" }} />}
        </>
      )}
    </Section>
  );
}

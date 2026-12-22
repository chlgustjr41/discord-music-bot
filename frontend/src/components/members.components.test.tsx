/**
 * The members-only sections: the Discord sign-in, and what the command
 * history and the log show to whom.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityLog } from "./ActivityLog";
import { CommandHistory } from "./CommandHistory";
import { safeMembersUrl, setMemberLogin, signInMember, signOutMember } from "../lib/memberAccess";

vi.mock("../firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({ doc: vi.fn(), updateDoc: vi.fn() }));

const URL_ = "https://control.test/control/members";
const TOKEN = "a".repeat(64);
const calls = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>();
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const command = (id: string, over = {}) => ({
  id, command: "play", args: "IU", user: "Bob", source: "discord", transcript: "",
  callCount: 1, timestamp: 1_700_000_000_000, ...over,
});

beforeEach(() => {
  calls.mockReset();
  calls.mockImplementation(async () => reply({ ok: true }));
  vi.stubGlobal("fetch", (url: string | URL, options?: RequestInit) => calls(String(url), options));
  setMemberLogin({ token: TOKEN, name: "ada" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const openHistory = (url: string | null = URL_) => {
  render(<CommandHistory serverId="42" membersUrl={url} />);
  fireEvent.click(screen.getByRole("button", { name: /Command History/ }));
};
const openLog = () => {
  render(
    <ActivityLog
      serverId="42"
      membersUrl={URL_}
      entries={[{ id: 1, message: "Bob added a song", timestamp: new Date() } as never]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Log/ }));
};

describe("CommandHistory", () => {
  it("shows a member the commands, and deletes through the bot", async () => {
    calls.mockImplementation(async (url) =>
      url.includes("/delete") ? reply({ ok: true }) : reply({ commands: [command("a1"), command("b2", { args: "jazz" })] }),
    );
    openHistory();
    fireEvent.click(await screen.findByText("j!play IU"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls).toHaveBeenCalledTimes(3)); // list, delete, list
    const [url, options] = calls.mock.calls[1];
    expect(url).toBe(`${URL_}/commands/delete?guildId=42`);
    expect(options).toMatchObject({ method: "POST", body: '{"ids":["a1"]}' });
    fireEvent.click(screen.getByRole("button", { name: "Clear All" }));
    await waitFor(() => expect(calls).toHaveBeenCalledTimes(5));
    expect(calls.mock.calls[3][1]).toMatchObject({ body: '{"all":true}' });
  });

  it("asks for nothing until it is opened, then for a sign-in", () => {
    signOutMember(URL_);
    calls.mockClear();
    render(<CommandHistory serverId="42" membersUrl={URL_} />);
    expect(screen.queryByText("Sign in with Discord")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Command History/ }));
    expect(screen.getByRole("button", { name: "Sign in with Discord" })).toBeInTheDocument();
    expect(calls).not.toHaveBeenCalled();
  });

  it("tells someone who is not in the server so, and shows nothing", async () => {
    calls.mockImplementation(async () => reply({ error: "not-a-member" }, 403));
    openHistory();
    expect(await screen.findByText(/not in this server/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("goes back to the sign-in when the bot no longer knows the token", async () => {
    calls.mockImplementation(async () => reply({ error: "unauthorized" }, 401));
    openHistory();
    expect(await screen.findByText(/sign-in has ended/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in with Discord" })).toBeInTheDocument();
    expect(localStorage.getItem("jacky:discordLogin")).toBeNull();
  });

  it("says so when this bot has no sign-in", () => {
    openHistory(null);
    expect(screen.getByText(/no Discord sign-in/)).toBeInTheDocument();
  });
});

describe("ActivityLog", () => {
  it("shows the entries only once the bot has confirmed a member", async () => {
    let answer: (r: Response) => void = () => {};
    calls.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    openLog();
    expect(screen.queryByText("Bob added a song")).not.toBeInTheDocument();
    await act(async () => answer(reply({ ok: true })));
    expect(screen.getByText("Bob added a song")).toBeInTheDocument();
  });

  it("shows none of them to anyone else", async () => {
    calls.mockImplementation(async () => reply({ error: "not-a-member" }, 403));
    openLog();
    expect(await screen.findByText(/not in this server/)).toBeInTheDocument();
    expect(screen.queryByText("Bob added a song")).not.toBeInTheDocument();
  });
});

describe("signing in", () => {
  const popup = () => {
    const win = { close: vi.fn(), opener: {}, location: { href: "" } };
    vi.spyOn(window, "open").mockReturnValue(win as never);
    return win;
  };

  it("opens Discord, waits for the bot, and one sign-in opens every section", async () => {
    signOutMember(URL_);
    vi.useFakeTimers();
    const win = popup();
    let polls = 0;
    calls.mockReset();
    calls.mockImplementation(async (url) => {
      if (url.endsWith("/auth/start")) return reply({ state: "s1", authorizeUrl: "https://discord.com/oauth2/authorize?x=1" });
      if (url.includes("/auth/poll")) return ++polls < 2 ? reply({ status: "pending" }, 202) : reply({ token: TOKEN, discordUserName: "ada" });
      return url.includes("/commands") ? reply({ commands: [command("a1")] }) : reply({ ok: true });
    });
    openHistory();
    openLog();
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Sign in with Discord" })[0]);
    });
    expect(win.location.href).toBe("https://discord.com/oauth2/authorize?x=1");
    expect(win.opener).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    expect(win.close).toHaveBeenCalled();
    expect(screen.getByText("j!play IU")).toBeInTheDocument();
    expect(screen.getByText("Bob added a song")).toBeInTheDocument();
    expect(screen.queryByText("Sign in with Discord")).not.toBeInTheDocument();
  });

  it("can be cancelled, which closes the window", async () => {
    signOutMember(URL_);
    const win = popup();
    calls.mockImplementation(() => new Promise(() => {}));
    openHistory();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with Discord" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(win.close).toHaveBeenCalled();
    expect(screen.getByText("Sign-in cancelled.")).toBeInTheDocument();
  });

  it("explains a blocked window, and never leaves for anywhere but Discord", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const signal = new AbortController().signal;
    expect(await signInMember(URL_, signal)).toEqual({ error: expect.stringMatching(/pop-ups/) });
    const win = popup();
    calls.mockImplementation(async () => reply({ state: "s", authorizeUrl: "https://discord.com.evil.test/" }));
    expect(await signInMember(URL_, signal)).toHaveProperty("error");
    expect(win.location.href).toBe("");
  });

  it("sends a token only to an address the bot would publish", () => {
    expect(safeMembersUrl(URL_)).toBe(URL_);
    for (const bad of ["http://control.test/control/members", "https://x.test/", `${URL_}?a=1`, "https://u:p@x.test/control/members", null]) {
      expect(safeMembersUrl(bad)).toBeNull();
    }
  });
});

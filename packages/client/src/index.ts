import {
  isSession,
  isMemoryEntry,
  HarnessError,
  type ClientTransport,
  type SessionEvent,
  type MemoryEntry,
} from "@pi-web/protocol";

function session(value: unknown) {
  if (!isSession(value))
    throw new HarnessError("BAD_RESPONSE", "Invalid session snapshot");
  return value;
}
export function createClient(transport: ClientTransport) {
  const get = async (sessionId: string) =>
    session(await transport.request({ v: 1, type: "session.get", sessionId }));
  return {
    sessions: {
      create: async () =>
        session(await transport.request({ v: 1, type: "session.create" })),
      get,
      list: async () => {
        const list = await transport.request({ v: 1, type: "session.list" });
        if (!Array.isArray(list))
          throw new HarnessError("BAD_RESPONSE", "Expected session list");
        return list.map(session);
      },
      subscribe(
        sessionId: string,
        listener: (e: SessionEvent) => void,
        onError?: (error: unknown) => void,
      ) {
        let latest = -1,
          active = true;
        function receive(e: SessionEvent) {
          if (active && e.sessionId === sessionId && e.sequence > latest) {
            latest = e.sequence;
            listener(e);
          }
        }
        const off = transport.subscribe(receive);
        void get(sessionId)
          .then((snapshot) =>
            receive({
              kind: "snapshot",
              sessionId,
              sequence: snapshot.sequence,
              snapshot,
            }),
          )
          .catch((e) => {
            if (active) onError?.(e);
          });
        return () => {
          active = false;
          off();
        };
      },
    },
    runs: {
      async start(input: {
        sessionId: string;
        input: string;
        requestId?: string;
      }) {
        const result = await transport.request({
          v: 1,
          type: "run.start",
          ...input,
          requestId: input.requestId ?? crypto.randomUUID(),
        });
        if (
          !result ||
          typeof result !== "object" ||
          !("id" in result) ||
          typeof result.id !== "string"
        )
          throw new HarnessError("BAD_RESPONSE", "Expected run id");
        return { id: result.id };
      },
      async cancel(runId: string) {
        await transport.request({ v: 1, type: "run.cancel", runId });
      },
    },
    memory: {
      async put(entry: MemoryEntry) {
        await transport.request({ v: 1, type: "memory.put", entry });
      },
      async delete(scope: string, id: string) {
        await transport.request({ v: 1, type: "memory.delete", scope, id });
      },
      async search(scope: string, query = "", tags: string[] = []) {
        const entries = await transport.request({
          v: 1,
          type: "memory.search",
          scope,
          query,
          tags,
        });
        if (!Array.isArray(entries) || !entries.every(isMemoryEntry))
          throw new HarnessError("BAD_RESPONSE", "Invalid memory entries");
        return entries;
      },
    },
  };
}
export type HarnessClient = ReturnType<typeof createClient>;

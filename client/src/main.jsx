import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { createRoot } from "react-dom/client";
import { BookMarked, Check, Clock3, GitBranch, GitCommitHorizontal, Layers,
  LoaderCircle, Search, TriangleAlert, X } from "lucide-react";
import "./style.css";
import "./details.css";

const states = {
  queued: ["Queued", Clock3],
  running: ["Running", LoaderCircle],
  passed: ["Passed", Check],
  passed_with_flaky: ["Passed with flaky tests", TriangleAlert],
  failed: ["Failed", X],
  error: ["Error", TriangleAlert],
  timed_out: ["Timed out", Clock3],
};

function duration({ startedAt, finishedAt }) {
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.floor(ms / 1000);
  if (!seconds) return "<1s";
  return seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + seconds % 60 + "s";
}

function active(run) {
  return run?.status === "queued" || run?.status === "running";
}

function useRuns(id) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let timer, request, socket, poll = true;
    const url = id ? "/api/runs/" + encodeURIComponent(id) : "/api/runs";
    async function load(force = false) {
      if (request && !force) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (id && [400, 404].includes(response.status)) {
          if (controller.signal.aborted) return;
          poll = false;
          setError("Run not found");
          return;
        }
        if (!response.ok) throw new Error();
        const next = await response.json();
        if (controller.signal.aborted) return;
        poll = !id || active(next);
        setData(previous => {
          if (!id || !active(next) || !previous) return next;
          const live = previous.steps?.find(step => step.live);
          if (!live || next.steps?.some(step => step.name === live.name)) return next;
          return { ...next, steps: [...(next.steps ?? []), live] };
        });
        setError("");
      } catch {
        if (!controller.signal.aborted) setError(id ? "Couldn’t refresh run. Retrying…" : "Couldn’t refresh runs. Retrying every 5 seconds.");
      } finally {
        if (request === controller) request = null;
        if (!controller.signal.aborted && !poll) stop();
      }
    }
    function update(message) {
      if (message.runId !== id.toLowerCase()) return;
      if (message.type === "run") return load(true);
      const live = message.type === "output";
      if (!live && message.type !== "step") return;
      if (!live && request) load(true);
      setData(run => {
        if (!active(run)) return run;
        const steps = (run.steps ?? []).filter(step => !step.live && step.name !== message.step);
        return { ...run, status: "running", steps: [...steps, { ...message, name: message.step, live }] };
      });
    }
    function stop() {
      clearInterval(timer);
      request?.abort();
      request = null;
      socket?.removeAllListeners();
      socket?.disconnect();
    }
    function start(event) {
      if (event && !event.persisted) return;
      poll = true;
      if (id) {
        socket = io({ transports: ["websocket"] });
        socket.on("connect", () => {
          socket.emit("subscribe", id, ({ ok }) => {
            if (ok) load(true);
          });
        });
        socket.on("update", update);
      }
      load();
      timer = setInterval(load, 5000);
    }
    start();
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", start);
    return () => {
      stop();
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", start);
    };
  }, [id]);
  return { data, error };
}

function Badge({ run }) {
  const [label, Icon] = states[run.status] || states.error;
  return <span className={"badge " + run.status}><Icon />{label}</span>;
}

function Row({ run }) {
  const href = "#/runs/" + run._id;
  return <tr onClick={event => {
    if (!event.target.closest("a")) location.hash = href;
  }}>
    <td><a href={href}><strong><BookMarked />{run.repository}</strong></a></td>
    <td><span><GitBranch />{run.branch}</span></td>
    <td><code><GitCommitHorizontal />{run.commitId.slice(0, 7)}</code></td>
    <td><Badge run={run} /></td>
    <td><time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString(undefined, {
      month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit",
    })}</time></td>
    <td>{duration(run)}</td>
  </tr>;
}

function Log({ output }) {
  const box = useRef(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current) box.current.scrollTop = box.current.scrollHeight;
  }, [output]);
  return <pre ref={box} tabIndex={0} onScroll={({ currentTarget: el }) => {
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
  }}>{output}</pre>;
}

function Tests({ results = [] }) {
  const labels = ["Failed", "Flaky", "Passed"];
  const colors = ["failed", "passed_with_flaky", "passed"];
  const rank = test => test.flaky ? 1 : test.attempts.includes("failed") ? 0 : 2;
  const rows = [...results].sort((a, b) => rank(a) - rank(b));
  const rounds = Array.from({ length: Math.max(0, ...rows.map(t => t.attempts.length)) }, (_, i) => i);
  return <>
    <h2>Tests</h2>
    <div className="table">
      {!rows.length ? <p>No test results yet</p> : <table aria-label="Tests">
        <thead><tr>
          <th>File</th><th>Name</th>
          {rounds.map(i => <th key={i}>Attempt {i + 1}</th>)}
          <th>Result</th>
        </tr></thead>
        <tbody>{rows.map(test => <tr key={test._id}>
          <td>{test.file}</td><td>{test.name}</td>
          {rounds.map(i => <td key={i}>{test.attempts[i] ?? "—"}</td>)}
          <td><span className={"badge " + colors[rank(test)]}>{labels[rank(test)]}</span></td>
        </tr>)}</tbody>
      </table>}
    </div>
  </>;
}

function Details({ id }) {
  const { data: run, error } = useRuns(id);
  return <>
    <header><nav>
      <b><Layers />TrueRed</b>
      {!error && active(run) && <span>Auto-refresh · 5s</span>}
    </nav></header>
    <main className="details">
      <a href="#/">← Runs</a>
      {error && <p role="alert">{error}</p>}
      {!run && !error && <p role="status">Loading run…</p>}
      {run && <>
        <section><h1>{run.repository}</h1><Badge run={run} /></section>
        <div className="summary">
          <span><GitBranch />{run.branch}</span>
          <span><Clock3 />Total duration {duration(run)}</span>
          <code><GitCommitHorizontal />{run.commitId}</code>
        </div>
        <Tests results={run.testResults} />
        <h2>Steps</h2>
        {!run.steps?.length && <p role="status">No steps yet</p>}
        {run.steps?.map(step => <article key={step.name}>
          <div className="step">
            <h3>{step.name}</h3>
            {step.live ? <span>Running</span> : <>
              <span>Exit code {step.exitCode ?? "—"}</span>
              <span><Clock3 />{step.durationMs} ms</span>
            </>}
          </div>
          <Log output={step.output} />
        </article>)}
      </>}
    </main>
  </>;
}

function Flaky() {
  const [tests, setTests] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/flaky-tests", { signal: controller.signal });
        if (!response.ok) throw new Error();
        setTests(await response.json());
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    load();
    return () => controller.abort();
  }, []);
  return <>
    <header><nav><b><Layers />TrueRed</b><a href="#/">← Runs</a></nav></header>
    <main>
      <section><h1>Flaky tests</h1></section>
      {error ? <p role="alert">Couldn’t load flaky tests.</p>
        : !tests ? <p role="status">Loading flaky tests…</p>
        : !tests.length ? <p role="status">No flaky tests yet</p>
        : tests.map(test => <article className="step" style={{ overflowWrap: "anywhere" }}
            key={JSON.stringify([test.repository, test.file, test.name])}>
          <div style={{ marginRight: "auto" }}>
            <h3>{test.name}</h3>
            {test.repository} · {test.file}
          </div>
          <span className="badge passed_with_flaky">
            flaky in {test.flakyRuns} of {test.totalRuns} runs
          </span>
          <a href={"#/runs/" + test.lastFlakyRunId} style={{ textDecoration: "underline" }}>
            Last flaky run · <time dateTime={test.lastFlakyAt}>{new Date(test.lastFlakyAt).toLocaleString()}</time>
          </a>
        </article>)}
    </main>
  </>;
}

function List() {
  const { data: runs, error } = useRuns();
  const [query, setQuery] = useState("");
  const rows = runs?.filter(run =>
    [run.repository, run.branch, run.commitId, run.status].some(value =>
      value.toLowerCase().includes(query.trim().toLowerCase())));
  return <>
    <header><nav>
      <b><Layers />TrueRed</b>
      <a href="#/flaky">Flaky tests</a>
      <span className={error ? "offline" : "live"}>
        {error ? "Reconnecting" : "Auto-refresh · 5s"}
      </span>
    </nav></header>
    <main>
      <section>
        <h1>Runs {runs && <small>{rows.length}</small>}</h1>
        <label><Search /><input type="search" aria-label="Search runs" placeholder="Search runs"
          value={query} onChange={event => setQuery(event.target.value)} /></label>
      </section>
      {error && <p role="alert">{error}</p>}
      <div className="table">
        <table aria-label="Recent runs">
          <thead><tr>{["Repository", "Branch", "Commit", "Status", "Created", "Duration"]
            .map(title => <th key={title}>{title}</th>)}</tr></thead>
          <tbody>{rows?.map(run => <Row key={run._id} run={run} />)}</tbody>
        </table>
        {!rows?.length && <p role="status">{!runs ? (error ? "Runs unavailable" : "Loading runs…")
          : runs.length ? "No matching runs" : "No runs yet"}</p>}
      </div>
    </main>
  </>;
}

function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  if (hash === "#/flaky") return <Flaky />;
  const id = hash.match(/^#\/runs\/([^/]+)$/)?.[1];
  return id ? <Details key={id} id={id} /> : <List />;
}

createRoot(document.getElementById("root")).render(<App />);

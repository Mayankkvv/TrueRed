import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BookMarked, Check, Clock3, GitBranch, GitCommitHorizontal, Layers,
  LoaderCircle, Search, TriangleAlert, X } from "lucide-react";
import "./style.css";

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

function useRuns() {
  const [runs, setRuns] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let timer, request;
    async function load() {
      if (request) return;
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch("/api/runs", { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error();
        if (!controller.signal.aborted) {
          setRuns(data);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (request === controller) request = null;
      }
    }
    function stop() {
      clearInterval(timer);
      request?.abort();
      request = null;
    }
    function start() {
      clearInterval(timer);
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
  }, []);
  return { runs, error };
}

function Row({ run }) {
  const [label, Icon] = states[run.status] || states.error;
  return <tr>
    <td><strong><BookMarked />{run.repository}</strong></td>
    <td><span><GitBranch />{run.branch}</span></td>
    <td><code><GitCommitHorizontal />{run.commitId.slice(0, 7)}</code></td>
    <td><span className={"badge " + run.status}><Icon />{label}</span></td>
    <td><time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString(undefined, {
      month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit",
    })}</time></td>
    <td>{duration(run)}</td>
  </tr>;
}

function App() {
  const { runs, error } = useRuns();
  const [query, setQuery] = useState("");
  const rows = runs?.filter(run =>
    [run.repository, run.branch, run.commitId, run.status].some(value =>
      value.toLowerCase().includes(query.trim().toLowerCase())));
  return <>
    <header><nav>
      <b><Layers />TrueRed</b>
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
      {error && <p role="alert">Couldn’t refresh runs. Retrying every 5 seconds.</p>}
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

createRoot(document.getElementById("root")).render(<App />);

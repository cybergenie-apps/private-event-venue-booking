"use client";

import { useState, type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { displayDate, Failure, Glyph, messageOf, requestJson, Status } from "./ui";

type Props = {
  event: AppRecord;
  records: AppRecord[];
  zone: string;
  onOpen: (row: AppRecord) => void;
  reload: () => Promise<unknown>;
};

export function EventTasks({event, records, zone, onOpen, reload}: Props) {
  const [templateId, setTemplateId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [openedAt] = useState(() => Date.now());
  const templates = records.filter((row) => row.kind === "task_template" && row.status === "active" &&
    (!row.location_id || row.location_id === event.location_id));
  const tasks = records.filter((row) => row.kind === "task" && row.parent_id === event.id && row.status !== "archived")
    .sort((left, right) => (left.starts_at ?? "").localeCompare(right.starts_at ?? "") || left.title.localeCompare(right.title));
  const canApply = Date.parse(event.starts_at ?? "") > openedAt && ["draft", "held", "proposed", "accepted", "confirmed"].includes(event.status);

  async function apply(eventForm: FormEvent<HTMLFormElement>) {
    eventForm.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await requestJson<{created: number}>("event-tasks/apply", {
        event: event.id, template: templateId, version: event.version,
      });
      await reload();
      setMessage(result.created ? result.created + (result.created === 1 ? " task added." : " tasks added.") : "This template was already applied.");
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <h3>Event prep</h3>
    {canApply && templates.length ? <form onSubmit={apply}>
      <div className="actions">
        <select aria-label="Task template" required value={templateId} onChange={(change) => setTemplateId(change.target.value)}>
          <option value="">Choose a template</option>
          {templates.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}
        </select>
        <button className="button primary" disabled={busy || !templateId} type="submit">
          <Glyph name="list" size={16}/> {busy ? "Adding tasks…" : "Apply template"}
        </button>
      </div>
    </form> : <p>{canApply ? "Set up a template under Task templates." : "Set a start time for an upcoming event to apply a template."}</p>}
    {error ? <Failure>{error}</Failure> : null}
    {message ? <p className="notice panel-gap" role="status">{message}</p> : null}
    {tasks.length ? <div className="feed-list linked panel-gap">
      {tasks.map((row) => <button className="feed-item" key={row.id} type="button" onClick={() => onOpen(row)}>
        <span><strong>{row.title}</strong><small>{displayDate(row.starts_at, zone)}</small></span><Status value={row.status}/>
      </button>)}
    </div> : <p className="muted">Tasks linked to this event will appear here.</p>}
  </section>;
}

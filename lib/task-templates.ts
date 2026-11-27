import type { Profile } from "./model";
import { admin, must } from "./database";
import { assertOperator } from "./records";

export async function applyTaskTemplate(profile: Profile, event: string, template: string, version: number) {
  assertOperator(profile);
  const created = must(await admin().rpc("app_apply_event_task_template", {
    p_actor: profile.id, p_event_id: event, p_template_id: template, p_version: version,
  })) as number;
  return { created };
}

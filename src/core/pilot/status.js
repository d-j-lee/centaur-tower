// The autopilot's status: where the one state its screens tell is made (D46). For now it holds the predicate that
// decides whether the autopilot is on at all (D112) — the journal, the account folders, the pilot's routes and the
// chip all ask this and nothing else, and whatever else comes to turn the autopilot on joins it here. No input or output.

/** Whether the autopilot stands: only where the policy says `pilot.enabled` is true. @param {object|null} config */
export function standing(config) { return config?.pilot?.enabled === true; }

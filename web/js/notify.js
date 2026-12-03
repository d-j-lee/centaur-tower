// Desktop notifications: off until their settings panel is here. The page calls notify() where one would be sent.

/** The human's notification settings, as this browser keeps them. */
export function notifySettings() {
  return { enabled: false };
}

/** Sends a notification when the settings allow it (they do not yet). @returns {boolean} whether one was sent */
export function notify() {
  return false;
}

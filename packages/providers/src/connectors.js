import { metaConnector } from "./meta/connector.js";
import { xConnector } from "./x/connector.js";
import { instagramLoginConnector } from "./instagram-login/connector.js";
import { linkedinConnector, linkedinCmaConnector } from "./linkedin/connector.js";
import { youtubeConnector } from "./youtube/connector.js";
import { tiktokConnector } from "./tiktok/connector.js";
import { tiktokBusinessConnector } from "./tiktok-business/connector.js";

export const DEFAULT_CONNECTORS = [
  metaConnector,
  xConnector,
  instagramLoginConnector,
  linkedinConnector,
  linkedinCmaConnector,
  youtubeConnector,
  tiktokConnector,
  tiktokBusinessConnector,
];

/** @param {object[]} [list] connectors (tests inject fakes) */
export function createConnectorRegistry(list = DEFAULT_CONNECTORS) {
  return new Map(list.map((c) => [c.id, c]));
}

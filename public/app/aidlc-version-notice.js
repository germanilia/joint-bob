// The question an open conversation asks when its folder is on an older AI-DLC than this machine has.
import { sendSocket } from "./chat-controls.js";

const notice = document.querySelector("#aidlcVersionNotice");
const title = document.querySelector("#aidlcVersionTitle");
const detail = document.querySelector("#aidlcVersionDetail");
const upgradeButton = document.querySelector("#aidlcUpgradeButton");
const keepButton = document.querySelector("#aidlcKeepButton");

/** Only a server that answers is asked: its `ready` says the folder uses AI-DLC. */
let asking = false;

function answer(upgrade) {
  upgradeButton.disabled = keepButton.disabled = true;
  sendSocket({ type: "aidlcVersion", upgrade });
}

upgradeButton.addEventListener("click", () => answer(true));
keepButton.addEventListener("click", () => answer(false));

export function askAidlcVersion() {
  if (asking) sendSocket({ type: "aidlcVersion" });
}

/** A conversation is ready: what the previous one showed is gone. */
export function watchAidlcVersion(usesAidlc) {
  asking = usesAidlc === true;
  notice.hidden = true;
  askAidlcVersion();
}

export function showAidlcVersion({ offer, problem }) {
  notice.hidden = !offer && !problem;
  upgradeButton.hidden = keepButton.hidden = !offer;
  upgradeButton.disabled = keepButton.disabled = false;
  title.textContent = offer ? `AI-DLC ${offer.to} is available` : "AI-DLC was not updated here";
  detail.textContent = [
    offer ? `This folder is on ${offer.from}. Upgrading changes AI-DLC's files here, for every conversation in this folder.` : "",
    problem ?? "",
  ].filter(Boolean).join(" ");
  keepButton.textContent = offer ? `Keep ${offer.from}` : "";
}

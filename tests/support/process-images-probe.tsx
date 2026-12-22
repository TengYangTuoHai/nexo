/** Throwaway probe: the transcript's process chain on its own, with pictures a
 * tool returned, so the grid drawn outside the chain can be checked and
 * screenshotted without a daemon, a thread, or an agent. */
import { mount, View } from "nsh";
import { activeEnvironmentId } from "../../src/appModel";
import { callImageKey, rememberCallImage } from "../../src/callImages";
import { palette } from "../../src/theme";
import { setActiveThread } from "../../src/threads";
import { StepProcessGroup } from "../../src/transcriptProcess";
import { TranscriptImageLightbox } from "../../src/transcriptImages";
import type { ProcessRow, ToolImage } from "../../src/timeline";

const WIDE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAABpElEQVR42u3TMQ0AIAwAwapCFjPCmJmxwYwDJnS0ueQUfPLR+gKSCgnAwICBAQODgQEDAwYGDAwGBgwMGBgMDBgYMDBgYDAwYGDAwICBwcCAgQEDg4EBAwMGBgwMBgYMDBgYMDAYGDAwYGAwMGBgwMCAgcHAgIEBA4OBVQADAwYGDAwGBgwMGBgwMBgYMDBgYDAwYGDAwICBwcCAgQEDAwaGEgOPeYGkDAwGBgwMGBgMDBgYMDBgYDAwYGDAwGBgwMCAgQEDg4EBAwMGBgwMBgYMDBgYDAwYGDAwYGAwMGBgwMCAgcHAgIEBA4OBAQMDBgYMDAYGDAwYGAysAhgYMDBgYDAwYGDAwICBwcCAgQEDg4EBAwMGBgwMBgYMDBgYMDDUGHifByRlYDAwYGDAwGBgwMCAgQEDg4EBAwMGBgMDBgYMDBgYDAwYGDAwYGAwMGBgwMBgYMDAgIEBA4OBAQMDBgYMDAYGDAwYGAwMGBgwMGBgMDBgYMDAYGAVwMCAgQEDg4EBAwMGBgwMBgYMDBgYDAwYGDAwYGAwMGBgwMCAgaGED2aETtesfQYcAAAAAElFTkSuQmCC";
const TALL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAALQAAADwCAIAAAAmZtkfAAABu0lEQVR42u3SMQ0AIAwAwapDFcEXCzM2MIAAJgzUQJNLTsHnY48GqZAAc2AOzIE5MAfmwByYA3NgDjAH5sAcmANzYA7MgTkwB+YAc2AOzIE5MAfmwByYA3NgDjAH5sAcmANzYA7MgTkwB+bAHGAOzIE5MAfmwByYA3NgDswB5sAcmANzYA7MgTkwB+bAHGAOzIE5MAfmwByYA3NgDsyBOcAcmANzYA7MgTkoM8edHVLmwByYA3NgDsyBOTAH5sAcmAPMgTkwB+bAHJgDc2AOzIE5wByYA3NgDsyBOTAH5sAcmAPMgTkwB+bAHJgDc2AOzIE5MAeYA3NgDsyBOTAH5sAcmANzgDkwB+bAHJgDc2AOzIE5MAeYA3NgDsyBOTAH5sAcmANzYA4wB+bAHJgDc2AO6szxzoKUOTAH5sAcmANzYA7MgTkwB+YAc2AOzIE5MAfmwByYA3NgDjAH5sAcmANzYA7MgTkwB+YAc2AOzIE5MAfmwByYA3NgDswB5sAcmANzYA7MgTkwB+bAHGAOzIE5MAfmwByYA3NgDswB5sAcmANzYA7MgTkwB+bAHJgDzIE5MAfmwByYgzI+E65msGwpmloAAAAASUVORK5CYII=";

const asImage = (src: string): ToolImage => ({ kind: "data", src });

const READ = { at: null, failed: false, running: false, variant: "read" as const, input: "" };

const multi: ProcessRow = {
  kind: "process",
  id: "probe-multi",
  turnId: "probe-multi",
  at: null,
  items: [
    { kind: "thought", id: "probe-thought", at: null, text: "Look at both screenshots before answering." },
    { ...READ, kind: "call", id: "probe-read-a", name: "Read", label: "/work/first.png", path: "/work/first.png", images: [asImage(WIDE)] },
    { ...READ, kind: "call", id: "probe-read-b", name: "Read", label: "/work/second.png", path: "/work/second.png", images: [asImage(TALL)] },
  ],
  running: false,
  openTurn: false,
  activity: "read",
  detail: "",
  counts: [{ kind: "read", count: 2 }],
  seat: "fold",
  startedAt: null,
  endedAt: null,
  images: [asImage(WIDE), asImage(TALL)],
};

const single: ProcessRow = {
  kind: "process",
  id: "probe-single",
  turnId: "probe-single",
  at: null,
  items: [
    { ...READ, kind: "call", id: "probe-read-one", name: "Read", label: "/work/one.png", path: "/work/one.png", images: [asImage(WIDE)] },
  ],
  running: false,
  openTurn: false,
  activity: "read",
  detail: "",
  counts: [{ kind: "read", count: 1 }],
  seat: "fold",
  startedAt: null,
  endedAt: null,
  images: [asImage(WIDE)],
};

/* A tool result that names its picture instead of carrying it, the way a current
 * daemon sends one. The first has its bytes already (the cache is what a fetch
 * writes into), the second does not: its box says it is loading, which is the
 * state a row shows between being drawn and its bytes arriving. */
const NAMED = "b".repeat(64) + ".bin";
const MISSING = "c".repeat(64) + ".bin";
setActiveThread("probe-thread");
rememberCallImage(
  callImageKey(activeEnvironmentId(), "probe-thread", NAMED),
  `data:image/png;base64,${WIDE.split(",")[1]}`,
  WIDE.length,
);

const named: ProcessRow = {
  kind: "process",
  id: "probe-named",
  turnId: "probe-named",
  at: null,
  items: [
    {
      ...READ,
      kind: "call",
      id: "probe-read-named",
      name: "read_image",
      label: "/work/named.png",
      path: "/work/named.png",
      images: [
        { kind: "ref", ref: NAMED, mimeType: "image/png", bytes: 964_321, width: 320, height: 180 },
        { kind: "ref", ref: MISSING, mimeType: "image/png", bytes: 12_345 },
      ],
    },
  ],
  running: false,
  openTurn: false,
  activity: "read",
  detail: "",
  counts: [{ kind: "read", count: 1 }],
  seat: "fold",
  startedAt: null,
  endedAt: null,
  images: [
    { kind: "ref", ref: NAMED, mimeType: "image/png", bytes: 964_321, width: 320, height: 180 },
    { kind: "ref", ref: MISSING, mimeType: "image/png", bytes: 12_345 },
  ],
};

function Probe() {
  return (
    <View
      testID="probe"
      style={{ width: 720, padding: 24, gap: 16, backgroundColor: palette.background }}
    >
      <StepProcessGroup row={() => multi} />
      <StepProcessGroup row={() => single} />
      <StepProcessGroup row={() => named} />
      <TranscriptImageLightbox />
    </View>
  );
}

mount(Probe);

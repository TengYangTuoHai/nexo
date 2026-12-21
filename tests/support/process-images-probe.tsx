/** Throwaway probe: the transcript's process chain on its own, with pictures a
 * tool returned, so the grid drawn outside the chain can be checked and
 * screenshotted without a daemon, a thread, or an agent. */
import { mount, View } from "nsh";
import { palette } from "../../src/theme";
import { StepProcessGroup } from "../../src/transcriptProcess";
import { TranscriptImageLightbox } from "../../src/transcriptImages";
import type { ProcessRow } from "../../src/timeline";

const WIDE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAABpElEQVR42u3TMQ0AIAwAwapCFjPCmJmxwYwDJnS0ueQUfPLR+gKSCgnAwICBAQODgQEDAwYGDAwGBgwMGBgMDBgYMDBgYDAwYGDAwICBwcCAgQEDg4EBAwMGBgwMBgYMDBgYMDAYGDAwYGAwMGBgwMCAgcHAgIEBA4OBVQADAwYGDAwGBgwMGBgwMBgYMDBgYDAwYGDAwICBwcCAgQEDAwaGEgOPeYGkDAwGBgwMGBgMDBgYMDBgYDAwYGDAwGBgwMCAgQEDg4EBAwMGBgwMBgYMDBgYDAwYGDAwYGAwMGBgwMCAgcHAgIEBA4OBAQMDBgYMDAYGDAwYGAysAhgYMDBgYDAwYGDAwICBwcCAgQEDg4EBAwMGBgwMBgYMDBgYMDDUGHifByRlYDAwYGDAwGBgwMCAgQEDg4EBAwMGBgMDBgYMDBgYDAwYGDAwYGAwMGBgwMBgYMDAgIEBA4OBAQMDBgYMDAYGDAwYGAwMGBgwMGBgMDBgYMDAYGAVwMCAgQEDg4EBAwMGBgwMBgYMDBgYDAwYGDAwYGAwMGBgwMCAgaGED2aETtesfQYcAAAAAElFTkSuQmCC";
const TALL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAALQAAADwCAIAAAAmZtkfAAABu0lEQVR42u3SMQ0AIAwAwapDFcEXCzM2MIAAJgzUQJNLTsHnY48GqZAAc2AOzIE5MAfmwByYA3NgDjAH5sAcmANzYA7MgTkwB+YAc2AOzIE5MAfmwByYA3NgDjAH5sAcmANzYA7MgTkwB+bAHGAOzIE5MAfmwByYA3NgDswB5sAcmANzYA7MgTkwB+bAHGAOzIE5MAfmwByYA3NgDsyBOcAcmANzYA7MgTkoM8edHVLmwByYA3NgDsyBOTAH5sAcmAPMgTkwB+bAHJgDc2AOzIE5wByYA3NgDsyBOTAH5sAcmAPMgTkwB+bAHJgDc2AOzIE5MAeYA3NgDsyBOTAH5sAcmANzgDkwB+bAHJgDc2AOzIE5MAeYA3NgDsyBOTAH5sAcmANzYA4wB+bAHJgDc2AO6szxzoKUOTAH5sAcmANzYA7MgTkwB+YAc2AOzIE5MAfmwByYA3NgDjAH5sAcmANzYA7MgTkwB+YAc2AOzIE5MAfmwByYA3NgDswB5sAcmANzYA7MgTkwB+bAHGAOzIE5MAfmwByYA3NgDswB5sAcmANzYA7MgTkwB+bAHJgDzIE5MAfmwByYgzI+E65msGwpmloAAAAASUVORK5CYII=";

const READ = { at: null, failed: false, running: false, variant: "read" as const, input: "" };

const multi: ProcessRow = {
  kind: "process",
  id: "probe-multi",
  turnId: "probe-multi",
  at: null,
  items: [
    { kind: "thought", id: "probe-thought", at: null, text: "Look at both screenshots before answering." },
    { ...READ, kind: "call", id: "probe-read-a", name: "Read", label: "/work/first.png", path: "/work/first.png", images: [WIDE] },
    { ...READ, kind: "call", id: "probe-read-b", name: "Read", label: "/work/second.png", path: "/work/second.png", images: [TALL] },
  ],
  running: false,
  openTurn: false,
  activity: "read",
  detail: "",
  counts: [{ kind: "read", count: 2 }],
  seat: "fold",
  startedAt: null,
  endedAt: null,
  images: [WIDE, TALL],
};

const single: ProcessRow = {
  kind: "process",
  id: "probe-single",
  turnId: "probe-single",
  at: null,
  items: [
    { ...READ, kind: "call", id: "probe-read-one", name: "Read", label: "/work/one.png", path: "/work/one.png", images: [WIDE] },
  ],
  running: false,
  openTurn: false,
  activity: "read",
  detail: "",
  counts: [{ kind: "read", count: 1 }],
  seat: "fold",
  startedAt: null,
  endedAt: null,
  images: [WIDE],
};

function Probe() {
  return (
    <View
      testID="probe"
      style={{ width: 720, padding: 24, gap: 16, backgroundColor: palette.background }}
    >
      <StepProcessGroup row={() => multi} />
      <StepProcessGroup row={() => single} />
      <TranscriptImageLightbox />
    </View>
  );
}

mount(Probe);

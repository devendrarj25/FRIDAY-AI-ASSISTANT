/**
 * What a build does before it packs: settle every pin the manifest needs from the resolver, then copy each resolved
 * record into its asset (scripts/build-friday-models.cjs `settlePins` and `materializeAssets`). The stub answers from
 * the pin's own `sizeHint` and a stable fake digest and commit, so no network and no real digest sits in a test.
 */
import { fakeCommit, fakeSha } from "./resolved-fixture";

type Pin = { revision?: string | null; files: Record<string, Record<string, any>> } & Record<
  string,
  any
>;

/** The stub resolver of a build: the file's size hint, a fake digest of `hf:<pin>:<file>`, one commit per pin. */
export const stubResolveFile =
  (sizeOf?: (pin: string, file: string, entry: Pin) => number | undefined) =>
  async ({ pin, file, entry }: { pin: string; file: string; entry: Pin }) => ({
    ok: true,
    revision: fakeCommit(pin),
    sha256: fakeSha(`hf:${pin}:${file}`),
    bytes: (sizeOf?.(pin, file, entry) ?? Number(entry.files[file]?.["sizeHint"])) || 0,
    digestSource: "official",
  });

/** The manifest and the pin table a build packs against: every needed file settled, every copy asset carrying its record. */
export async function settleManifest(
  pack: any,
  manifest: any,
  pins: Record<string, any>,
  resolveFile = stubResolveFile(),
): Promise<{ manifest: any; pins: any; settled: any }> {
  const settled = await pack.settlePins({ manifest, pins, resolveFile });
  return { manifest: pack.materializeAssets(manifest, settled), pins: settled.pins, settled };
}

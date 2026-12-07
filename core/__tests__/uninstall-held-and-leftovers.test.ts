/**
 * A silent uninstall used to exit 0 with FRIDAY.exe still in the program folder (a program held a file) after the Apps &
 * Features entry was already gone, and an update, a keep-uninstall and an adopted-folder Delete all left an empty
 * "backup" folder or FRIDAY's own logs\setup.log in the owner's folder. These checks read installer.nsh (the Wine run
 * of the built installer showed the same; the Windows jobs run the real thing).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const nsh = readFileSync("installer/build/installer.nsh", "utf8").replace(/\r\n/g, "\n");
const block = (start: string, end: string) => {
  const from = nsh.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  const to = nsh.indexOf(end, from);
  expect(to, end).toBeGreaterThan(from);
  return nsh.slice(from, to);
};

describe("the program folder removal is checked", () => {
  const removal = block("!macro customRemoveFiles", "!macroend");

  it("keeps electron-builder's own removal and its busy-file rollback for an update", () => {
    expect(removal).toContain("Call un.atomicRMDir");
    expect(removal).toContain("Call un.restoreFiles");
    expect(removal).toContain("RMDir /r $INSTDIR");
    expect(removal.indexOf("Call un.atomicRMDir")).toBeLessThan(
      removal.indexOf("RMDir /r $INSTDIR"),
    );
  });

  it("retries at the next restart, logs, tells the owner and ends with exit code 2 when the folder stays", () => {
    const after = removal.slice(removal.indexOf("RMDir /r $INSTDIR"));
    expect(after).toContain("${IfNot} ${isUpdated}");
    expect(after).toContain('${FileExists} "$INSTDIR\\FRIDAY.exe"');
    expect(after).toContain("RMDir /r /REBOOTOK $INSTDIR");
    expect(after).toContain('"$FridayUnRoot\\logs\\setup.log"');
    expect(after).toContain("MessageBox MB_OK|MB_ICONEXCLAMATION");
    expect(after).toContain("/SD IDOK");
    expect(after).toContain("SetErrorLevel 2");
  });
});

describe("no empty folder or log of FRIDAY's own is left in the owner's folder", () => {
  it("Setup drops the empty safety-copy folder after a successful install or update", () => {
    const tail = block(
      'Delete "$FridayRoot\\backup\\${FRIDAY_APP_DIR}.previous.extracted"',
      "CreateDirectory",
    );
    expect(tail).toContain('RMDir "$FridayRoot\\backup"');
    expect(tail).not.toContain('RMDir /r "$FridayRoot\\backup"');
  });

  it("a keep-uninstall drops it too, empty only", () => {
    const keep = block(
      '${If} $FridayUnMode != "delete"\n  ${AndIf} $FridayUnRoot != ""',
      "!macroend",
    );
    expect(keep).toContain('RMDir "$FridayUnRoot\\backup"');
    expect(keep).not.toMatch(/RMDir \/r "\$FridayUnRoot\\backup"/);
  });

  it("Delete all in an adopted folder removes setup.log by name and the emptied folders, never a source checkout's", () => {
    const adopted = block(
      '!insertmacro FridayUnOwnFolder "runtime"',
      "your other files and FRIDAY's settings",
    );
    expect(adopted).toContain('${If} $FridayUnSource != "1"');
    expect(adopted).toContain('Delete "$FridayUnRoot\\logs\\setup.log"');
    expect(adopted).toContain('RMDir "$FridayUnRoot\\logs"');
    expect(adopted).toContain('RMDir "$FridayUnRoot\\backup"');
    expect(adopted).not.toMatch(/RMDir \/r "\$FridayUnRoot\\(logs|backup)"/);
  });
});

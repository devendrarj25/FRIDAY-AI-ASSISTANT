"""What reaches the phone's own shell: a text is typed, never run, and every failure has its reason."""

import shlex
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import devices_android  # noqa: E402

LAUNCHER = "android.intent.category.LAUNCHER"


class _Phone:
    """adb plus the phone's `sh`: one line is split again by the rules of a shell, as the real one does."""

    def __init__(self) -> None:
        self.ran: list[list[str]] = []
        self.screen = ""
        self.packages = ["com.whatsapp", "com.whatsapp.w4b", "com.android.settings", "org.example.notes"]
        self.window = "mDreamingLockscreen=false"
        self.answers: dict[str, tuple[int, str, str]] = {}

    def run(self, argv, **kwargs):
        assert kwargs["encoding"] == "utf-8" and kwargs["timeout"]
        words = argv[1:]
        if words[0] == "-s":
            words = words[2:]
        if words[0] != "shell":
            code, out, err = self.answers.get(words[0], (0, "", ""))
            return types.SimpleNamespace(returncode=code, stdout=out, stderr=err)
        assert len(words) == 2, "the phone's shell must get one quoted line"
        lexer = shlex.shlex(words[1], posix=True, punctuation_chars=True)
        lexer.whitespace_split, lexer.commenters = True, ""
        commands: list[list[str]] = [[]]
        for token in lexer:
            if token and set(token) <= set(";&|"):
                commands.append([])
            else:
                commands[-1].append(token)
        out = ""
        for command in commands:
            self.ran.append(command)
            if command[:2] == ["dumpsys", "window"]:
                out = self.window
            elif command[0] == "pm":
                out = "\n".join(f"package:{name}" for name in self.packages)
            elif command[:2] == ["input", "text"]:
                self.screen += command[2].replace("%s", " ")
            elif command[:2] == ["input", "keyevent"]:
                self.screen += {"66": "\n", "61": "\t"}[command[2]]
        code, said, err = self.answers.get(self.ran[-1][0], (0, out, ""))
        return types.SimpleNamespace(returncode=code, stdout=said, stderr=err)

    def acted(self) -> list[list[str]]:
        return [row for row in self.ran if row[0] not in ("dumpsys", "pm")]


@pytest.fixture
def phone(monkeypatch):
    fake = _Phone()
    monkeypatch.setattr(devices_android, "_adb_path", lambda: "adb")
    monkeypatch.setattr(devices_android.subprocess, "run", fake.run)
    return fake


@pytest.mark.parametrize(
    "text",
    [
        "hello world",
        "Rock & Roll; echo PWNED",
        "it's ok",
        'say "hi" $(reboot) `id`',
        "50%s off",
        "a|b > c\nline 2\tend",
    ],
)
def test_text_is_typed_as_it_is_and_never_run(phone, text):
    result = devices_android.type_text(text)
    assert result["ok"] is True and result["typed"] == len(text)
    assert phone.screen == text
    assert {row[0] for row in phone.acted()} == {"input"}


def test_letters_the_phone_cannot_take_are_refused_before_any_is_typed(phone):
    for text in ("नमस्ते", "price ₹5", "ok\x07"):
        result = devices_android.type_text(text)
        assert result["ok"] is False and "Nothing was typed" in result["error"]
    assert devices_android.type_text("")["ok"] is False
    assert phone.ran == []


def test_an_app_name_cannot_carry_a_command(phone):
    for name in ("com.x; echo PWNED", "com.x && reboot", "$(reboot)"):
        assert devices_android.open_app(name)["ok"] is False
    assert phone.acted() == []
    assert devices_android.start_activity("com.x/.Main; reboot")["ok"] is False
    assert devices_android.start_activity("com.example.app/.MainActivity")["ok"] is True
    assert phone.acted() == [["am", "start", "-n", "com.example.app/.MainActivity"]]


def test_an_app_opens_by_package_or_by_its_own_name(phone):
    assert devices_android.open_app("com.android.settings")["package"] == "com.android.settings"
    # WhatsApp, not WhatsApp Business, though both hold the word.
    assert devices_android.open_app("WhatsApp")["package"] == "com.whatsapp"
    assert phone.acted()[-1] == ["monkey", "-p", "com.whatsapp", "-c", LAUNCHER, "1"]
    unsure = devices_android.open_app("android")
    assert unsure["ok"] is True and unsure["package"] == "com.android.settings"
    many = devices_android.open_app("com")
    assert many["ok"] is False and "Say which one" in many["error"]
    assert "No installed app" in devices_android.open_app("zzz")["error"]


def test_the_real_reason_of_a_failure_is_kept(phone):
    phone.answers["pm"] = (1, "", "error: device offline")
    assert "device offline" in devices_android.open_app("notes")["error"]
    phone.answers["monkey"] = (0, "** No activities found to run, monkey aborted.", "")
    gone = devices_android.open_app("com.not.here")
    assert gone["ok"] is False and "not installed" in gone["error"]


@pytest.mark.parametrize("sign", ["mDreamingLockscreen=true", "mShowingLockscreen=true", "isKeyguardShowing=true"])
def test_a_locked_phone_is_left_alone(phone, sign):
    phone.window = "x" * 150_000 + f"\n  {sign}\n"
    for act in (
        lambda: devices_android.type_text("1234"),
        lambda: devices_android.tap(1, 2),
        lambda: devices_android.open_app("com.whatsapp"),
    ):
        assert act()["locked"] is True
    assert phone.acted() == []


def test_the_lines_adb_prints_when_it_starts_are_not_phones(phone):
    phone.answers["devices"] = (
        0,
        "* daemon not running; starting now at tcp:5037\n* daemon started successfully\n"
        "List of devices attached\nR58M1 device product:x model:Galaxy_S21\nZX9 unauthorized",
        "",
    )
    rows = devices_android.list_devices()["devices"]
    assert [(row["serial"], row["state"], row["model"]) for row in rows] == [
        ("R58M1", "device", "Galaxy S21"),
        ("ZX9", "unauthorized", "ZX9"),
    ]

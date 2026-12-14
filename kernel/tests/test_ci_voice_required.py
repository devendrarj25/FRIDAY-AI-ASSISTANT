"""FRIDAY_CI_REQUIRE_VOICE=1 turns a missing voice wheel from a skip into a failure (conftest.py), and nothing else.

Default behaviour must not change: a developer PC without the voice wheels still skips. The wheels named here are
probed through a submodule that does not exist, so the result is the same whether or not the wheel is installed.
"""

from __future__ import annotations

from pathlib import Path

import conftest as suite
import pytest

pytest_plugins = ["pytester"]

MISSING_VOICE = "onnx_asr.friday_no_such_module"
MISSING_OTHER = "friday_no_such_wheel_for_tests"


def _is_skipped(modname: str) -> bool:
    try:
        pytest.importorskip(modname)
    except pytest.skip.Exception:
        return True
    except pytest.fail.Exception:
        return False
    raise AssertionError(f"{modname} unexpectedly imported")


def test_default_keeps_skipping_every_missing_wheel(monkeypatch):
    monkeypatch.delenv(suite.VOICE_REQUIRED_ENV, raising=False)
    assert suite.voice_required() is False
    assert _is_skipped(MISSING_VOICE) is True
    assert _is_skipped("faster_whisper.friday_no_such_module") is True
    assert _is_skipped(MISSING_OTHER) is True


@pytest.mark.parametrize("value", ["1", "true", "TRUE", " yes ", "on"])
def test_required_mode_fails_a_missing_voice_wheel(monkeypatch, value):
    monkeypatch.setenv(suite.VOICE_REQUIRED_ENV, value)
    assert suite.voice_required() is True
    for name in (
        MISSING_VOICE,
        "faster_whisper.friday_no_such_module",
        "onnxruntime.friday_no_such_module",
        "numpy.friday_no_such_module",
    ):
        assert _is_skipped(name) is False, name


@pytest.mark.parametrize("value", ["", "0", "false", "no", "off", "2", "maybe"])
def test_other_values_do_not_switch_it_on(monkeypatch, value):
    monkeypatch.setenv(suite.VOICE_REQUIRED_ENV, value)
    assert suite.voice_required() is False
    assert _is_skipped(MISSING_VOICE) is True


def test_required_mode_leaves_non_voice_wheels_alone(monkeypatch):
    monkeypatch.setenv(suite.VOICE_REQUIRED_ENV, "1")
    assert _is_skipped(MISSING_OTHER) is True
    assert _is_skipped("httpx.friday_no_such_module") is True
    assert _is_skipped("fastapi.friday_no_such_module") is True


def test_required_mode_still_imports_a_present_module(monkeypatch):
    monkeypatch.setenv(suite.VOICE_REQUIRED_ENV, "1")
    assert pytest.importorskip("json").dumps({"a": 1}) == '{"a": 1}'
    assert __import__("pytest").importorskip("os").sep


def test_failure_names_the_wheel_the_variable_and_the_fix(monkeypatch):
    monkeypatch.setenv(suite.VOICE_REQUIRED_ENV, "1")
    with pytest.raises(pytest.fail.Exception) as raised:
        pytest.importorskip(MISSING_VOICE)
    text = str(raised.value)
    assert MISSING_VOICE in text
    assert suite.VOICE_REQUIRED_ENV in text
    assert "Install the voice wheels" in text


def test_wheel_names_are_matched_by_their_first_part():
    assert suite.is_voice_wheel("faster_whisper")
    assert suite.is_voice_wheel("faster_whisper.vad")
    assert suite.is_voice_wheel("onnx_asr.models.nemo")
    assert not suite.is_voice_wheel("onnx")
    assert not suite.is_voice_wheel("numpy_extras")
    assert not suite.is_voice_wheel("pymupdf")


def test_patch_is_installed_once(request):
    # Configuring again (a nested session) must not wrap the wrapper a second time.
    first = pytest.importorskip
    suite.pytest_configure(request.config)
    assert pytest.importorskip is first


def _run_module_level_probe(pytester, monkeypatch, required: bool):
    if required:
        monkeypatch.setenv(suite.VOICE_REQUIRED_ENV, "1")
    else:
        monkeypatch.delenv(suite.VOICE_REQUIRED_ENV, raising=False)
    pytester.makeconftest(Path(suite.__file__).read_text(encoding="utf-8"))
    pytester.makepyfile(
        test_wheel=f"""
        import pytest

        wheel = pytest.importorskip({MISSING_VOICE!r})

        def test_uses_the_wheel():
            assert wheel
        """
    )
    return pytester.runpytest_inprocess("-p", "no:cacheprovider")


def test_module_level_probe_is_skipped_by_default(pytester, monkeypatch):
    result = _run_module_level_probe(pytester, monkeypatch, required=False)
    result.assert_outcomes(skipped=1)


def test_module_level_probe_errors_when_required(pytester, monkeypatch):
    result = _run_module_level_probe(pytester, monkeypatch, required=True)
    result.assert_outcomes(errors=1)
    result.stdout.fnmatch_lines(["*FRIDAY_CI_REQUIRE_VOICE=1*"])

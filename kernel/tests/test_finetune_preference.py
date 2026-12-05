"""DPO, ORPO and KTO in the friday-own trainer: the data rules, the TRL config, and one run against stand-in libraries.

TRL, torch and a base model are not run here: they are replaced by recording stand-ins, so the tests pin what FRIDAY
hands to the trainers and what it writes afterwards, not what TRL computes.
"""

import json
import sys
import types
from pathlib import Path

import finetune_lora
import pytest


def write_rows(path: Path, rows: list[dict]) -> Path:
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    return path


def pairs(n: int) -> list[dict]:
    return [{"prompt": f"p{i}", "chosen": f"good {i}", "rejected": f"bad {i}"} for i in range(n)]


def labelled(n_good: int, n_bad: int) -> list[dict]:
    return [{"prompt": f"p{i}", "completion": f"c{i}", "label": i < n_good} for i in range(n_good + n_bad)]


def events(capsys: pytest.CaptureFixture[str]) -> list[dict]:
    return [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]


def test_the_methods_are_the_four_the_main_process_knows() -> None:
    assert finetune_lora.METHODS == ("sft", "dpo", "orpo", "kto")
    assert finetune_lora.PREFERENCE_METHODS == ("dpo", "orpo", "kto")


def test_pair_rows_need_a_prompt_and_two_different_texts(tmp_path: Path) -> None:
    rows = [
        *pairs(2),
        {"prompt": "x", "chosen": "same", "rejected": "same"},
        {"prompt": "", "chosen": "a", "rejected": "b"},
        {"prompt": "x", "chosen": "a"},
        {"prompt": "x", "chosen": "a", "rejected": "  "},
    ]
    path = write_rows(tmp_path / "d.jsonl", rows)
    path.write_text(path.read_text(encoding="utf-8") + "not json\n[1]\n", encoding="utf-8")
    for method in ("dpo", "orpo"):
        assert finetune_lora.load_preferences(path, method) == pairs(2)


def test_kto_rows_need_a_real_boolean_label(tmp_path: Path) -> None:
    rows = [
        *labelled(1, 1),
        {"prompt": "x", "completion": "y", "label": "true"},
        {"prompt": "x", "completion": "y", "label": 1},
        {"prompt": "x", "completion": "", "label": True},
    ]
    kept = finetune_lora.load_preferences(write_rows(tmp_path / "d.jsonl", rows), "kto")
    assert [r["label"] for r in kept] == [True, False]
    with pytest.raises(ValueError):
        finetune_lora.load_preferences(tmp_path / "d.jsonl", "sft")


def test_too_few_rows_or_one_sided_kto_data_are_refused() -> None:
    with pytest.raises(ValueError, match="Only 7 owner-authored"):
        finetune_lora.check_preference_rows(pairs(7), "dpo")
    finetune_lora.check_preference_rows(pairs(8), "orpo")
    with pytest.raises(ValueError, match="both liked"):
        finetune_lora.check_preference_rows(labelled(8, 0), "kto")
    with pytest.raises(ValueError, match="both liked"):
        finetune_lora.check_preference_rows(labelled(0, 8), "kto")
    finetune_lora.check_preference_rows(labelled(5, 3), "kto")


def test_kto_weights_keep_the_ratio_inside_the_documented_band() -> None:
    assert finetune_lora.kto_weights(labelled(4, 4)) == (1.0, 1.0)
    desirable, undesirable = finetune_lora.kto_weights(labelled(6, 3))
    assert (desirable, undesirable) == (1.0, 2.0)
    desirable, undesirable = finetune_lora.kto_weights(labelled(2, 6))
    assert (desirable, undesirable) == (3.0, 1.0)
    assert finetune_lora.kto_weights(labelled(5, 0)) == (1.0, 1.0)


def test_the_config_uses_a_gentle_default_rate_and_never_reports_or_saves_checkpoints(tmp_path: Path) -> None:
    job = {"output": str(tmp_path / "out"), "seed": 7}
    cfg = finetune_lora.preference_config(job, "dpo", cuda=True, rows=pairs(8))
    assert cfg["learning_rate"] == finetune_lora.DEFAULT_PREFERENCE_LR < 2e-4
    assert cfg["beta"] == 0.1 and cfg["seed"] == 7 and cfg["fp16"] is True
    assert cfg["save_strategy"] == "no" and cfg["report_to"] == []
    assert cfg["output_dir"] == str(tmp_path / "out" / "checkpoints")
    assert "desirable_weight" not in cfg
    own = finetune_lora.preference_config({**job, "learningRate": 1e-5, "beta": 0.3}, "orpo", cuda=False, rows=[])
    assert own["learning_rate"] == 1e-5 and own["beta"] == 0.3 and own["fp16"] is False
    kto = finetune_lora.preference_config(job, "kto", cuda=False, rows=labelled(6, 3))
    assert (kto["desirable_weight"], kto["undesirable_weight"]) == (1.0, 2.0)
    assert kto["per_device_train_batch_size"] == 2 and kto["gradient_accumulation_steps"] == 2
    with pytest.raises(ValueError, match="at least 2"):
        finetune_lora.preference_config({**job, "batchSize": 1}, "kto", cuda=False, rows=labelled(6, 3))


def run_main(monkeypatch: pytest.MonkeyPatch, job: dict, tmp_path: Path) -> int:
    config = tmp_path / "job.json"
    config.write_text(json.dumps(job), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["finetune_lora.py", "--config", str(config)])
    try:
        finetune_lora.main()
    except SystemExit as stop:
        return int(stop.code or 0)
    return 0


def test_an_unknown_method_is_refused_by_name(monkeypatch, capsys, tmp_path) -> None:
    job = {"method": "ppo", "base": "b", "dataset": "d", "output": str(tmp_path / "out")}
    assert run_main(monkeypatch, job, tmp_path) == 1
    assert "ppo is not supported" in events(capsys)[-1]["error"]


def test_a_missing_trl_says_how_to_install(monkeypatch, capsys, tmp_path) -> None:
    for name in ("torch", "datasets", "peft", "transformers", "trl"):
        monkeypatch.setitem(sys.modules, name, None)
    job = {"method": "dpo", "base": "b", "dataset": "d", "output": str(tmp_path / "out")}
    assert run_main(monkeypatch, job, tmp_path) == 1
    assert "Install Manager" in events(capsys)[-1]["error"]


class Recorder:
    """Stands in for the TRL config, the trainer, the model and the tokenizer; remembers what it was given."""

    seen: dict = {}

    def __init__(self, **kwargs):
        type(self).seen["kwargs"] = kwargs
        self.kwargs = kwargs
        self.model = self
        self.state = types.SimpleNamespace(max_steps=5, global_step=5)

    def train(self):
        return types.SimpleNamespace(training_loss=0.25, global_step=5)

    def save_pretrained(self, folder):
        Path(folder, "adapter_config.json").write_text("{}", encoding="utf-8")


def install_stand_ins(monkeypatch: pytest.MonkeyPatch, method: str) -> dict:
    seen: dict = {}

    class Config(Recorder):
        pass

    class Trainer(Recorder):
        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            seen["trainer"] = kwargs

    modules = {
        "torch": {},
        "datasets": {"Dataset": types.SimpleNamespace(from_list=lambda rows: ("dataset", rows))},
        "peft": {
            "LoraConfig": lambda **kw: ("lora", kw),
            "prepare_model_for_kbit_training": lambda m: m,
            "__version__": "9.9",
        },
        "transformers": {"TrainerCallback": object},
        "trl": {
            "DPOConfig": Config,
            "DPOTrainer": Trainer,
            "KTOConfig": Config,
            "KTOTrainer": Trainer,
            "ORPOConfig": Config,
            "ORPOTrainer": Trainer,
        },
    }
    for name, attrs in modules.items():
        module = types.ModuleType(name)
        for key, value in attrs.items():
            setattr(module, key, value)
        monkeypatch.setitem(sys.modules, name, module)
    model = Recorder()
    monkeypatch.setattr(finetune_lora, "load_base", lambda base, quantised: (model, model, False, False))
    return seen


@pytest.mark.parametrize("method", ["dpo", "orpo", "kto"])
def test_a_preference_run_trains_with_trl_and_writes_the_same_record_as_sft(
    method, monkeypatch, capsys, tmp_path
) -> None:
    seen = install_stand_ins(monkeypatch, method)
    rows = labelled(6, 4) if method == "kto" else pairs(9)
    data = write_rows(tmp_path / "d.jsonl", rows)
    out = tmp_path / "out"
    job = {"id": "ft-x", "method": method, "base": "b", "dataset": str(data), "output": str(out), "rank": 8}
    assert run_main(monkeypatch, job, tmp_path) == 0
    stages = [e["stage"] for e in events(capsys)]
    assert stages[0] == "preparing" and stages[-1] == "done" and "failed" not in stages
    handed = seen["trainer"]
    assert handed["train_dataset"] == ("dataset", rows)
    assert handed["peft_config"][0] == "lora" and handed["peft_config"][1]["r"] == 8
    assert "processing_class" in handed
    meta = json.loads((out / "friday-adapter.json").read_text(encoding="utf-8"))
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert meta["method"] == result["method"] == method and meta["examples"] == len(rows)
    assert result["backend"] == "friday-own" and result["loss"] == 0.25
    assert (out / "adapter_config.json").is_file()


def test_a_preference_run_with_too_little_data_stops_before_loading_a_model(monkeypatch, capsys, tmp_path) -> None:
    install_stand_ins(monkeypatch, "dpo")
    monkeypatch.setattr(finetune_lora, "load_base", lambda *a: pytest.fail("the model must not load"))
    data = write_rows(tmp_path / "d.jsonl", pairs(3))
    job = {"method": "dpo", "base": "b", "dataset": str(data), "output": str(tmp_path / "out")}
    assert run_main(monkeypatch, job, tmp_path) == 1
    assert "Only 3 owner-authored preference row" in events(capsys)[-1]["error"]
    assert not (tmp_path / "out").exists()

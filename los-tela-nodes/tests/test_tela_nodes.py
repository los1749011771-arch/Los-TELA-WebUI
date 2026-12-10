"""请求、客户端与节点回归测试。使用 ComfyUI 自带 Python 时也验证节点和音视频转换。"""

from __future__ import annotations

import importlib
import json
import math
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import request as tela  # noqa: E402
from tela_client import TelaApiError, TelaClient, cached  # noqa: E402


class MathTest(unittest.TestCase):
    def test_align_frames(self):
        self.assertEqual(tela.align_frames(5), 5)
        self.assertEqual(tela.align_frames(24), 22)
        self.assertEqual(tela.align_frames(124), 124)
        self.assertEqual(tela.align_frames(1), 5)
        self.assertEqual(tela.align_frames(120, "H3-Image"), 1)

    def test_seconds_to_frames(self):
        self.assertEqual(tela.seconds_to_frames(5.0), 124)
        self.assertEqual(tela.seconds_to_frames(1.0), 22)
        self.assertEqual(tela.seconds_to_frames(3.0, "H3-Image"), 1)

    def test_align_size(self):
        self.assertEqual(tela.align_size(1280, 704), (1280, 704))
        self.assertEqual(tela.align_size(1920, 1080), (1920, 1088))
        self.assertEqual(tela.align_size(1000, 720), (992, 736))
        self.assertEqual(tela.align_size(0, 0), (32, 32))

    def test_window_presets(self):
        self.assertEqual(tela.resolve_window_preset("auto", 300), (None, None))
        self.assertEqual(tela.resolve_window_preset("single", 300), (300, 0))
        self.assertEqual(tela.resolve_window_preset("balanced", 100), (None, None))
        self.assertEqual(tela.resolve_window_preset("balanced", 300), (124, 17))
        self.assertEqual(tela.resolve_window_preset("smooth", 300), (158, 34))
        self.assertEqual(tela.resolve_window_preset("custom", 300, 90, 10), (90, 10))


class PeReferencesTest(unittest.TestCase):
    def test_three_images_match_official_template(self):
        self.assertEqual(tela.build_pe_references_block(3), (
            "<|image><|image|><image|><|image><|image|><image|><|image><|image|><image|>"
            "Ordered MiniMax-H3 references:\n"
            "<Picture 1>: supplied as image 1 above.\n"
            "<Picture 2>: supplied as image 2 above.\n"
            "<Picture 3>: supplied as image 3 above.\n\n"
            "Rewrite request:\ntask: REF2AV\n"
        ))

    def test_zero_refs(self):
        self.assertEqual(tela.build_pe_references_block(), "Rewrite request:\ntask: REF2AV\n")

    def test_mixed_refs(self):
        self.assertEqual(tela.build_pe_references_block(2, 1, 1, task="REF2AV"), (
            "<|image><|image|><image|><|image><|image|><image|>Ordered MiniMax-H3 references:\n"
            "<Picture 1>: supplied as image 1 above.\n"
            "<Picture 2>: supplied as image 2 above.\n"
            "<Video 1>: supplied as video 1 above.\n"
            "<Audio 1>: supplied as audio 1 above.\n\n"
            "Rewrite request:\ntask: REF2AV\n"
        ))

    def test_fl2av_modes(self):
        self.assertEqual(tela.build_pe_references_block(task="FL2AV", has_first=True, has_last=True, seconds=10.0), (
            "<|image><|image|><image|><|image><|image|><image|>"
            "Ordered MiniMax-H3 references:\n"
            "Picture 1: supplied as image 1 above; exact first frame at 0.00 seconds.\n"
            "Picture 2: supplied as image 2 above; exact final frame at 10.00 seconds.\n\n"
            "Rewrite request:\ntask: FL2AV\n"
        ))
        self.assertEqual(tela.build_pe_references_block(task="FL2VA", has_first=True, has_last=False), (
            "<|image><|image|><image|>"
            "Ordered MiniMax-H3 references:\n"
            "Picture 1: supplied as image 1 above; exact first frame at 0.00 seconds.\n\n"
            "Rewrite request:\ntask: I2AV\n"
        ))
        self.assertEqual(tela.build_pe_references_block(task="T2AV"), "Rewrite request:\ntask: T2AV\n")


class RenderRequestTest(unittest.TestCase):
    def base(self, **overrides):
        values = {
            "mode": "T2VA", "prompt": "a cat", "negativePrompt": "",
            "width": 1280, "height": 704,
            "seconds": 5.0, "sampler": tela.DEFAULT, "steps": 0, "cfg": 0.0, "seed": 7,
            "crf": 18, "pixFmt": tela.DEFAULT, "audioMode": "none", "audioPath": "",
            "refs": [], "model": None, "loras": None, "refmods": None, "shots": None, "inpaint": None,
        }
        values.update(overrides)
        return values

    def test_minimal_t2va(self):
        request = tela.build_render_request(self.base())
        self.assertEqual(request["mode"], "T2VA")
        self.assertEqual((request["width"], request["height"]), (1280, 704))
        self.assertEqual(request["frames"], 124)
        self.assertEqual(request["seed"], 7)
        self.assertEqual(request["audio"], "none")
        self.assertNotIn("sampler", request)
        self.assertNotIn("steps", request)

    def test_random_seed(self):
        self.assertEqual(tela.build_render_request(self.base(seed=-1))["seed"], -1)

    def test_size_snaps_to_32_grid(self):
        request = tela.build_render_request(self.base(width=1000, height=720))
        self.assertEqual((request["width"], request["height"]), (992, 736))

    def test_prompt_required(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(prompt="   "))

    def test_prompt_optional_with_shots(self):
        shots = [tela.build_shot("shot one"), tela.build_shot("shot two", chain=True)]
        request = tela.build_render_request(self.base(prompt="", shots=shots))
        self.assertEqual(len(request["shots"]), 2)
        self.assertFalse(request["shots"][0]["chain"])
        self.assertTrue(request["shots"][1]["chain"])

    def test_first_shot_chain_forced_off(self):
        shots = [tela.build_shot("only", chain=True)]
        request = tela.build_render_request(self.base(shots=shots))
        self.assertFalse(request["shots"][0]["chain"])

    def test_shots_override_top_level_seconds(self):
        shots = [tela.build_shot("one", seconds=1.0), tela.build_shot("two", seconds=3.0)]
        request = tela.build_render_request(self.base(seconds=5.0, shots=shots))
        self.assertEqual(request["frames"], 73)

    def test_too_many_shots(self):
        shots = [tela.build_shot(f"shot {index}") for index in range(33)]
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(shots=shots))

    def test_image_mode_rejects_shots(self):
        shots = [tela.build_shot("one")]
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(mode="H3-Image", shots=shots))

    def test_image_mode_single_frame(self):
        request = tela.build_render_request(self.base(mode="H3-Image"))
        self.assertEqual(request["frames"], 1)

    def test_t2va_rejects_visual_refs(self):
        refs = [{"absPath": "D:/refs/a.png"}]
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(refs=refs))

    def test_t2va_allows_audio_ref(self):
        refs = [{"absPath": "D:/refs/a.wav"}]
        request = tela.build_render_request(self.base(refs=refs))
        self.assertEqual(request["refs"][0]["kind"], "audio")

    def test_fl2va_requires_first_frame(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(mode="FL2VA"))

    def test_fl2va_rejects_visual_refs(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(
                mode="FL2VA", firstFrame="D:/refs/first.png", refs=[{"absPath": "D:/refs/a.png"}]))

    def test_first_frame_only_in_fl2va(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(firstFrame="D:/refs/first.png"))

    def test_ref2va_requires_reference(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(mode="Ref2VA"))

    def test_ref2va_accepts_refmod(self):
        request = tela.build_render_request(self.base(
            mode="Ref2VA", refmods=[{"absPath": "D:/data/refmods/hero.safetensors", "strength": 0.8, "copies": 2}]))
        self.assertEqual(request["refmods"][0]["copies"], 2)

    def test_ref2va_accepts_canvas(self):
        request = tela.build_render_request(self.base(mode="Ref2VA", inpaint={"canvas": "D:/refs/canvas.png"}))
        self.assertEqual(request["canvas"], "D:/refs/canvas.png")

    def test_refmod_ranges(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(
                mode="Ref2VA", refmods=[{"absPath": "D:/x.safetensors", "strength": 1.5}]))
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(
                mode="Ref2VA", refmods=[{"absPath": "D:/x.safetensors", "copies": 11}]))

    def test_mask_requires_canvas(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(inpaint={"mask": {"absPath": "D:/refs/m.png"}}))

    def test_facefix_requires_canvas_and_mask(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(inpaint={"canvas": "D:/refs/c.png", "facefix": True}))

    def test_inpaint_fields(self):
        request = tela.build_render_request(self.base(inpaint={
            "canvas": "D:/refs/c.png",
            "mask": {"absPath": "D:/refs/m.png", "invert": True, "grow": 8, "feather": 4},
            "denoise": 0.6, "diffDiffusion": "on", "facefix": True,
        }))
        self.assertEqual(request["mask"]["grow"], 8)
        self.assertEqual(request["denoise"], 0.6)
        self.assertTrue(request["facefix"])

    def test_unknown_reference_extension(self):
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(mode="Ref2VA", refs=[{"absPath": "D:/refs/a.txt"}]))

    def test_model_and_sampling_passthrough(self):
        request = tela.build_render_request(self.base(
            sampler="dpmpp_2m", steps=8, cfg=6.5, pixFmt="yuv444p",
            model={"checkpoint": "D:/m.safetensors", "quant": "nvfp4", "spark": "on",
                   "vramBudget": "12gb", "windowPreset": "single"},
        ))
        self.assertEqual(request["sampler"], "dpmpp_2m")
        self.assertEqual(request["steps"], 8)
        self.assertEqual(request["cfg"], 6.5)
        self.assertEqual(request["pixFmt"], "yuv444p")
        self.assertEqual(request["quant"], "nvfp4")
        self.assertEqual(request["windowFrames"], 124)
        self.assertEqual(request["windowOverlap"], 0)

    def test_audio_path(self):
        request = tela.build_render_request(self.base(audioMode="path", audioPath="D:/refs/voice.wav"))
        self.assertEqual(request["audio"], "D:/refs/voice.wav")
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(audioMode="path", audioPath=""))
        with self.assertRaises(ValueError):
            tela.build_render_request(self.base(audioMode="path", audioPath="D:/refs/voice.txt"))

    def test_localized_controls_and_legacy_engine_values(self):
        for label, mode in tela.AUDIO_LABELS.items():
            for value in (label, mode):
                expected = "D:/audio.wav" if mode == "path" else mode
                self.assertEqual(tela.build_render_request(self.base(audioMode=value, audioPath="D:/audio.wav"))["audio"], expected)
        for label, mode in tela.WINDOW_LABELS.items():
            self.assertEqual(tela.enum_label(mode, tela.WINDOW_LABELS), label)
            self.assertEqual(tela.resolve_window_preset(label, 300, 90, 17),
                             tela.resolve_window_preset(mode, 300, 90, 17))
        for label, mode in tela.SWITCH_LABELS.items():
            for value in (label, mode):
                request = tela.build_render_request(self.base(model={"spark": value}, inpaint={"diffDiffusion": value}))
                for key in ("spark", "diffDiffusion"):
                    if mode == "default":
                        self.assertNotIn(key, request)
                    else:
                        self.assertEqual(request[key], mode)
        for label, mode in tela.RETENTION_LABELS.items():
            for value in (label, mode):
                self.assertEqual(tela.build_refmod_payload("hero", [{"absPath": "D:/a.png"}], retention=value)["retention"], mode)

    def test_decoder_quantization_guardrails(self):
        for mode in ("int8", "int8:bf16"):
            self.assertEqual(tela.build_render_request(self.base(model={"vaeVideoDecQuant": mode}))["vaeVideoDecQuant"], mode)
        self.assertNotIn("vaeVideoDecQuant", tela.build_render_request(self.base(model={"vaeVideoDecQuant": "auto"})))
        for model in ({"vaeVideoDecQuant": "int4"}, {"quant": "w4a4"}, {"quant": "vae-video-dec=int4"}):
            with self.assertRaises(ValueError):
                tela.build_render_request(self.base(model=model))

    def test_build_shot_alignment(self):
        shot = tela.build_shot("hello", seconds=1.0, seed=3, cfg=5.0)
        self.assertEqual(shot["frames"], 22)
        self.assertEqual(shot["seed"], 3)
        self.assertEqual(shot["cfg"], 5.0)
        with self.assertRaises(ValueError):
            tela.build_shot("  ")


class RefModPayloadTest(unittest.TestCase):
    def test_minimal(self):
        payload = tela.build_refmod_payload("hero", [{"absPath": "D:/refs/a.png"}])
        self.assertEqual(payload["name"], "hero")
        self.assertNotIn("retention", payload)

    def test_name_pattern(self):
        for name in ("", "有中文", "a b", "x" * 65):
            with self.assertRaises(ValueError):
                tela.build_refmod_payload(name, [{"absPath": "D:/refs/a.png"}])

    def test_ascii_only_description(self):
        with self.assertRaises(ValueError):
            tela.build_refmod_payload("hero", [{"absPath": "D:/refs/a.png"}], description="中文描述")

    def test_size_format(self):
        tela.build_refmod_payload("hero", [{"absPath": "D:/refs/a.png"}], size="1mp")
        with self.assertRaises(ValueError):
            tela.build_refmod_payload("hero", [{"absPath": "D:/refs/a.png"}], size="big")

    def test_requires_refs(self):
        with self.assertRaises(ValueError):
            tela.build_refmod_payload("hero", [])


class NodeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        comfy_root = Path(sys.executable).resolve().parents[1] / "ComfyUI"
        sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
        if comfy_root.is_dir():
            sys.path.insert(0, str(comfy_root))
        if importlib.util.find_spec("comfy_api") is None:
            raise unittest.SkipTest("需要 ComfyUI SDK")
        cls.nodes = importlib.import_module("los-tela-nodes.nodes")

    def test_schema_limits_and_output_nodes(self):
        n = self.nodes
        group = n.TelaWebUIShot.define_schema().inputs[0]
        self.assertEqual(group.as_dict()["max"], 20)
        with patch.object(n, "_schema_models", return_value={}):
            self.assertEqual(n.TelaWebUILoraStack.define_schema().inputs[0].max, 20)
        slots = {f"shots.{i}.prompt": str(i) for i in range(20)}
        expanded = {"required": {}, "optional": {}, "dynamic_paths": {}, "list_paths": set()}
        n._DynamicGroup._expand_schema_for_dynamic(expanded, slots, ("", group.as_dict()), "required", ["shots"])
        self.assertIn("shots.19.prompt", expanded["required"])
        shots = n.TelaWebUIShot.execute([{"prompt": str(i), "seconds": 1} for i in range(20)])[0]
        self.assertEqual(len(tela.normalize_shots(shots)), 20)
        self.assertEqual((n.MAX_REF_IMAGES, n.MAX_REF_VIDEOS, n.MAX_REF_AUDIOS), (10, 6, 6))
        self.assertTrue(n.TelaWebUIFreeVram.define_schema().is_output_node)
        self.assertTrue(math.isnan(n.TelaWebUIFreeVram.fingerprint_inputs()))
        free_schema = n.TelaWebUIFreeVram.define_schema()
        self.assertTrue(free_schema.inputs[0].optional)
        self.assertEqual(len(free_schema.outputs), 2)
        client = Mock()
        client.free_vram.return_value = {"ok": True, "message": "freed"}
        sentinel = object()
        with patch.object(n, "TelaClient", return_value=client):
            passed, message = n.TelaWebUIFreeVram.execute("http://127.0.0.1:3001", anything=sentinel)
        self.assertIs(passed, sentinel)
        self.assertEqual(message, "freed")
        self.assertEqual(n.TelaWebUIRender.define_schema().outputs[4].display_name, "音频")

    def test_model_asset_defaults(self):
        n = self.nodes
        models = {
            "defaults": {
                "video": {"checkpoint": "D:/b", "textEncoder": "D:/t", "videoVae": "D:/v", "audioVae": "D:/a"},
                "image": {"imageVae": "D:/i"},
            },
            "checkpoints": [{"displayName": "H3", "absPath": path, "group": "video"} for path in ("D:/a", "D:/b")],
            "textEncoders": [{"displayName": "encoder", "absPath": "D:/t"}],
            "videoVaes": [{"displayName": "video", "absPath": "D:/v"}],
            "audioVaes": [{"displayName": "audio", "absPath": "D:/a"}],
            "imageVaes": [{"displayName": "image", "absPath": "D:/i"}],
        }
        labels = {"checkpoint": "视频 · H3 (2)", "text_encoder": "encoder", "video_vae": "video",
                  "audio_vae": "audio", "image_vae": "image"}
        for catalog, expected in ((models, labels), (None, dict.fromkeys(labels, n.AUTO)),
                                  ({**models, "checkpoints": []}, {**labels, "checkpoint": n.AUTO})):
            with self.subTest(expected=expected), patch.object(n, "_schema_models", return_value=catalog):
                inputs = {item.id: item for item in n.TelaWebUIModels.define_schema().inputs}
                self.assertEqual({key: inputs[key].default for key in labels}, expected)

    def test_model_acceleration_defaults(self):
        n = self.nodes
        with patch.object(n, "_schema_models", return_value=None):
            inputs = {item.id: item for item in n.TelaWebUIModels.define_schema().inputs}
        expected = {"quant": "int8", "spark": "开启", "step_cache": "tea",
                    "vram_budget": "16gb", "vae_video_dec_quant": "int8"}
        self.assertEqual({key: inputs[key].default for key in expected}, expected)
        self.assertEqual([option.key for option in inputs["window_preset"].options],
                         ["自动", "单窗", "均衡", "平滑", "自定义"])
        self.assertLess(list(inputs).index("window_preset"), list(inputs).index("vae_video_dec_quant"))

    def test_pe_refs_execute(self):
        import torch

        node = self.nodes.TelaWebUIPeRefs
        self.assertEqual(node.execute()[0], tela.build_pe_references_block())
        result = node.execute(
            task="REF2AV",
            ref_images={"ref_image_0": torch.zeros(2, 4, 4, 3), "ref_image_1": torch.zeros(4, 4, 3)},
            ref_videos={"ref_video_0": object(), "ref_video_1": None},
            ref_audios={"ref_audio_0": object(), "ref_audio_1": object()},
        )
        self.assertEqual(result[0], tela.build_pe_references_block(3, 1, 2, task="REF2AV"))
        fl = node.execute(task="FL2AV", seconds=8.0, first_frame=object(), last_frame=object())
        self.assertIn("exact final frame at 8.00 seconds.", fl[0])

    def test_optional_asset_defaults_and_legacy_rows(self):
        n = self.nodes
        with patch.object(n, "_schema_models", return_value={"loras": [{"displayName": "motion", "absPath": "D:/m"}]}):
            lora = {item.id: item for item in n.TelaWebUILoraStack.define_schema().inputs[0].template}
        with patch.object(n, "_schema_refmods", return_value=[{"name": "hero"}]):
            refmod = {item.id: item for item in n.TelaWebUIRefModLoader.define_schema().inputs[0].template}
        self.assertEqual(lora["mode"].default, "fold")
        for widget, selected in ((lora["lora"], "motion"), (refmod["refmod"], "hero")):
            self.assertEqual(widget.options, ["(未选择)", selected])
            self.assertEqual(widget.default, "(未选择)")
        empty = (None, "", "(未选择)", "(自动)")
        self.assertEqual(n.TelaWebUILoraStack.execute(loras=[{"lora": label} for label in empty])[0], [])
        self.assertEqual(n.TelaWebUIRefModLoader.execute(refmods=[{"refmod": name} for name in empty])[0], [])

    def test_render_defaults(self):
        inputs = {item.id: item for item in self.nodes.TelaWebUIRender.define_schema().inputs}
        self.assertEqual(inputs["sampler"].default, "lcm")
        self.assertEqual(inputs["pix_fmt"].default, "yuv420p")

    def test_lazy_asset_resolution(self):
        n = self.nodes
        client = Mock()
        client.models.return_value = {"loras": [{"displayName": "motion", "absPath": "D:/motion.safetensors"}],
                                      "textEncoders": [{"displayName": "encoder", "absPath": "D:/encoder.safetensors"}]}
        model = n.TelaWebUIModels.execute(n.AUTO, "encoder", n.AUTO, n.AUTO, n.NONE, "auto", "默认",
                                          n.DEFAULT, n.DEFAULT, {"window_preset": "自动"}, "int8")[0]
        loras = n.TelaWebUILoraStack.execute(loras=[{"lora": "motion"}, {"lora": "skip", "enabled": False}])[0]
        result, stack = n._resolve_models(client, model, loras)
        client.models.assert_called_once_with()
        self.assertEqual((result["imageVae"], result["textEncoder"], result["vaeVideoDecQuant"]),
                         ("off", "D:/encoder.safetensors", "int8"))
        self.assertEqual(stack, [{"absPath": "D:/motion.safetensors", "strength": 1.0}])
        n._resolve_models(client, {}, [])
        client.models.assert_called_once()
        built = {"absPath": "D:/built.safetensors"}
        n._resolve_refmods(client, [built])
        client.list_refmods.assert_not_called()
        client.list_refmods.return_value = [{"name": "hero", "absPath": "D:/hero.safetensors"}]
        rows = n.TelaWebUIRefModLoader.execute(refmods=[{"refmod": "hero"}, {"refmod": "hero"}])[0]
        self.assertEqual([r["absPath"] for r in n._resolve_refmods(client, [*rows, built])],
                         ["D:/hero.safetensors", "D:/hero.safetensors", built["absPath"]])
        client.list_refmods.assert_called_once_with()

    def test_video_canvas_and_mask(self):
        n = self.nodes
        video = Mock()
        opts = dict(denoise=0.5, invert=True, grow=3, feather=2, diff_diffusion="开启", facefix=False)
        for invalid in ({}, {"canvas": video, "canvas_video": video},
                        {"canvas": video, "mask": video, "mask_video": video}, {"canvas_video": video, "facefix": True}):
            with self.assertRaises(ValueError):
                n.TelaWebUIInpaint.execute(**(opts | invalid))
        raw = n.TelaWebUIInpaint.execute(**opts, canvas_video=video, mask_video=video)[0]
        client = Mock()
        client.upload.side_effect = [{"absPath": "D:/c.mp4"}, {"absPath": "D:/m.mp4"}]
        with patch.object(n.media, "temp_path", side_effect=["c.mp4", "m.mp4"]):
            leftovers = []
            cooked = n._upload_inpaint(client, raw, leftovers)
        self.assertEqual(leftovers, ["c.mp4", "m.mp4"])
        self.assertEqual(cooked["canvas"], "D:/c.mp4")
        self.assertEqual(cooked["mask"], {"absPath": "D:/m.mp4", "invert": True, "grow": 3, "feather": 2})
        with self.assertRaises(ValueError):
            tela.build_render_request({"mode": "H3-Image", "prompt": "x", "inpaint": cooked})

    def test_render_preserves_local_files_and_cancels_on_progress(self):
        n = self.nodes
        client = Mock()
        client.submit_job.return_value = {"id": "abc"}
        client.stream_job.return_value = iter([("progress", {"progress": 1})])
        with tempfile.TemporaryDirectory() as tmp:
            voice, ref, generated = [Path(tmp, name) for name in ("配音.wav", "参考.wav", "temp.wav")]
            for path in (voice, ref):
                path.write_bytes(b"local")
            client.upload.side_effect = lambda path: {"absPath": "D:/uploads/" + {
                str(voice): "voice.wav", str(ref): "ref.wav", str(generated): "temp.wav"}[path]}
            with patch.object(n, "TelaClient", return_value=client), patch.object(n.media, "temp_path", return_value=str(generated)), \
                 patch.object(n.media, "save_audio", side_effect=lambda audio, path: Path(path).write_bytes(b"temp")), \
                 patch.object(n, "throw_exception_if_processing_interrupted", side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    n.TelaWebUIRender.execute("T2VA", "cat", "", 640, 384, 1, tela.DEFAULT, 1, 1, 0, 18,
                                              tela.DEFAULT, {"audio_mode": "指定文件", "audio_path": str(voice)},
                                              str(ref), "localhost", ref_audios={"ref_audio_0": {}})
            client.stream_job.assert_called_once_with("abc", idle_timeout=0.25)
            client.cancel_job.assert_called_once_with("abc")
            self.assertEqual(client.submit_job.call_args.args[0]["audio"], "D:/uploads/voice.wav")
            self.assertEqual(voice.read_bytes(), b"local")
            self.assertEqual(ref.read_bytes(), b"local")
            self.assertFalse(generated.exists())
            for invalid in ("relative.wav", str(generated)):
                with self.assertRaises(ValueError):
                    n._upload_path(client, invalid)

    def test_multishot_summary_and_silent_video_output(self):
        import av
        import numpy as np

        n = self.nodes
        client = Mock()
        client.submit_job.return_value = {"id": "abc"}
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp, "silent.mp4"))
            with av.open(path, "w") as container:
                video = container.add_stream("mpeg4", rate=24)
                video.width = video.height = 32
                video.pix_fmt = "yuv420p"
                frame = av.VideoFrame.from_ndarray(np.zeros((32, 32, 3), dtype=np.uint8), format="rgb24")
                for packet in [*video.encode(frame), *video.encode(None)]:
                    container.mux(packet)
            client.stream_job.return_value = [("done", {"job": {"status": "completed", "outputPath": path}})]
            shots = [{"prompt": "one", "frames": 22}, {"prompt": "two", "frames": 39}]
            with patch.object(n, "TelaClient", return_value=client):
                result = n.TelaWebUIRender.execute("T2VA", "", "", 32, 32, 1, tela.DEFAULT, 1, 1, 0, 18,
                                                  tela.DEFAULT, "无声", "", "localhost", shots=shots)
            self.assertIn("共 2 镜 · 共 61 帧", result[3])
            self.assertIsNone(result[4])

    def test_audio_preserves_stereo_channels(self):
        import numpy as np

        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp, "stereo.wav"))
            samples = np.array([[0.5, -0.25], [-0.75, 0.125]], dtype=np.float32)
            self.nodes.media.save_audio({"waveform": samples, "sample_rate": 24000}, path)
            result = self.nodes.media.extract_video_audio(path)
            self.assertEqual(result["sample_rate"], 24000)
            waveform = result["waveform"].numpy()
            self.assertEqual(waveform.dtype, np.float32)
            np.testing.assert_allclose(waveform, samples[None, :, :], atol=0.0001)


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/health":
            self._json({"ok": True, "engineMode": "mock"})
        elif self.path == "/api/jobs/abc/stream":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            self.wfile.write(b": heartbeat\n\n")
            self.wfile.write(b"event: progress\ndata: {\"progress\": 42}\n\n")
            self.wfile.write(b"event: done\ndata: {\"job\": {\"status\": \"completed\"}}\n\n")
            self.wfile.flush()
        else:
            self._json({"message": "Not Found"}, status=404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        if self.path == "/api/uploads":
            self._json({"id": "1", "filename": "x.png", "absPath": "D:/uploads/x.png", "kind": "image"}, status=201)
        elif self.path == "/api/jobs":
            self._json({"job": {"id": "abc", "status": "queued"}}, status=201)
        elif self.path == "/api/vram/free":
            self._json({"ok": True, "message": "Tela is idle"})
        else:
            self._json({"message": f"unexpected body {len(body)}"}, status=400)


class ClientTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.client = TelaClient(f"http://127.0.0.1:{cls.server.server_address[1]}", timeout=5.0)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_health(self):
        self.assertEqual(self.client.health()["engineMode"], "mock")

    def test_submit_job(self):
        self.assertEqual(self.client.submit_job({"mode": "T2VA"})["id"], "abc")

    def test_upload(self):
        import tempfile

        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as handle:
            handle.write(b"\x89PNG\r\n\x1a\n")
            path = handle.name
        try:
            self.assertEqual(self.client.upload(path)["absPath"], "D:/uploads/x.png")
        finally:
            os.remove(path)

    def test_stream_job(self):
        events = list(self.client.stream_job("abc", idle_timeout=0.2))
        self.assertEqual([event for event, _ in events], ["progress", "done"])
        self.assertEqual(events[0][1]["progress"], 42)

    def test_free_vram(self):
        self.assertEqual(self.client.free_vram()["message"], "Tela is idle")

    def test_connection_error(self):
        client = TelaClient("http://127.0.0.1:1", timeout=1.0)
        with self.assertRaises(TelaApiError):
            client.health()

    def test_cached_ttl(self):
        calls = []

        def loader():
            calls.append(1)
            return len(calls)

        self.assertEqual(cached("unit-test-key", 30.0, loader), 1)
        self.assertEqual(cached("unit-test-key", 30.0, loader), 1)
        self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()

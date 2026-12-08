"""纯标准库测试：python -m unittest discover -s los-tela-nodes/tests

只覆盖不依赖 ComfyUI 的部分（请求组装、校验镜像、HTTP 客户端）。
"""

from __future__ import annotations

import json
import os
import sys
import threading
import unittest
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

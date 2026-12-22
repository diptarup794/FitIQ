# 0. Photo pipeline (computer vision front end)

**Code:** `backend/fitiq/cv/pipeline.py` · **Type:** pretrained vision models + geometry (not trained by FitIQ)

## What it does
It turns 1–4 customer photos (front, side, back, 45°) into raw **body observations** in cm, which the Body Measurement Model then calibrates:
1. **Quality gate** for each photo:
   - resolution, lighting, blur;
   - exactly one person, full body in frame;
   - pose (A-pose, arms away from the body);
   - which view the photo is.

   It gives specific retake tips, e.g. "arms are touching the body".
2. **Person segmentation:** cuts the person's silhouette out from the background.
3. **Pose landmarks:** 33 body keypoints (shoulders, hips, knees, ankles…).
4. **Scale:** cm per pixel = the user's height ÷ pixel height from the top of the head to the floor.
5. **Silhouette widths:** at anatomical levels (chest, waist, hip, shoulder) taken from the front/back view, and **depths** from the side view. The arms are cut out of the torso width.
6. **Multi-view consistency check:** the 45° width should match the ellipse implied by the front width and side depth. Disagreement lowers the quality score, which widens the measurement ranges.

**Privacy:** images are processed in memory and never written to disk. The UI only gets a silhouette overlay, never photo pixels.

## Models used (pretrained, off the shelf)
| Model | Source | Role |
|---|---|---|
| `pose_landmarker_heavy.task` | Google MediaPipe Pose (heavy) | 33 landmarks, up to 2 people (used to reject group photos) |
| `selfie_multiclass.tflite` | Google MediaPipe selfie multiclass segmenter | Person / hair / face / clothes / background mask |

## Inputs and outputs
| Input | Output observation (cm) |
|---|---|
| Front/back photo + height + gender | `f_chest_w`, `f_waist_w`, `f_hip_w`, `f_shoulder_w`, `arm_len`, `troch_h`, `acromial_h` |
| Side photo | `s_chest_d`, `s_waist_d`, `s_hip_d` |
| All views | Quality score 0–1, views used, consistency % error |

## Engineered logic
- **Anatomical levels:** chest, waist and hip heights are set from **ANSUR II mean landmark heights as a fraction of stature**, separately for men and women (e.g. male chest at 0.7256 × height), then anchored to the detected shoulder and hip landmarks.
- **Width at a level:** the median silhouette run over a ±3 px band. Arm segments are cut using the elbow and wrist landmark positions. Chest width is capped at 98% of shoulder width.
- **View classification:** from the shoulder-width to torso-height ratio and face visibility (`< 0.22` → side, `< 0.48` → angle45, otherwise front or back).
- **Quality thresholds:**
  - short side ≥ 480 px;
  - brightness between 45 and 225;
  - blur (Laplacian variance) ≥ 25;
  - the person fills ≥ 45% of the frame height;
  - feet visible;
  - arms away from the torso;
  - landmark visibility ≥ 0.5;
  - the photo passes if score ≥ 0.45 and there's no blocking issue.

## Tuning
No training. Thresholds and level fractions were set from ANSUR statistics and by testing on the demo user photos.

## Performance
- Validated as part of Model 1. That model was trained on **simulated** camera observations, with noise matching this pipeline (3.5% breadth, 4.5% depth and 2.5% length error, plus 0.5–3.5 cm clothing thickness).
- **Not yet validated on real photos against tape measurements.** This is planned with Pantaloons' WA2026 body fit data (see Model 1).

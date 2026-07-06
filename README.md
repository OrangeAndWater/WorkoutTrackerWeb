# Workout Tracker (Web)

A PWA version of the [WorkoutTracker Android app](https://github.com/OrangeAndWater/WorkoutTracker) —
plain HTML/CSS/JS, no build step, no server, no accounts. All data is stored locally in the
browser (IndexedDB).

**Use it:** open the hosted page, then "Add to Home Screen" (iOS Safari: Share → Add to Home
Screen) to install it like an app. Works offline after the first visit.

## Features

Same as the Android app:

- **Plans** — workout plans with exercise-name autocomplete.
- **Workout** — start from a plan; weights/reps pre-filled from last time; add/remove sets;
  live timer. An in-progress workout survives closing the app.
- **History** — calendar with training days, per-day details, delete entries.
- **Stats** — totals, workouts per month, and per-exercise progression charts
  (rep-based for bodyweight exercises).
- **Import/export** — JSON, same format as the Android app, so files move freely between both.

## JSON format

```json
{
  "sessions": [
    {
      "date": "2026-05-14",
      "time": "16:30",
      "name": "Push Day",
      "durationMin": 55,
      "exercises": [
        { "name": "Bench Press", "sets": [ { "weight": 80, "reps": 8 } ] }
      ]
    }
  ]
}
```

`date` is required; `time` and `durationMin` are optional.

## Hosting / development

Any static file host works (GitHub Pages, Netlify, …). Locally:

```
python -m http.server 8080
```

then open http://localhost:8080.

⚠️ Browser storage is not forever — deleting site data deletes your history.
Export a backup JSON now and then.

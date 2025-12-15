// src/App.jsx
import { useEffect, useMemo, useState } from "react";

/* Configuration */
const LOOKAHEAD_HOURS = 3;
const BACKEND_URL = "http://127.0.0.1:8000/predict"; // change if your backend is elsewhere

export default function App() {
  const [query, setQuery] = useState("Bhubaneswar");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [place, setPlace] = useState(null);
  const [hourly, setHourly] = useState(null);

  // Model output
  const [contaminationProbability, setContaminationProbability] = useState(null);
  const [mlLoading, setMlLoading] = useState(false);

  // User inputs (user must provide temperature & turbidity or leave blank to use defaults)
  const [userTemperature, setUserTemperature] = useState("");
  const [userTurbidity, setUserTurbidity] = useState("");

  /* --------------------- Helpers --------------------- */

  async function geocodeByName(name) {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
      name
    )}&count=1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error("Geocoding failed");
    const data = await res.json();
    if (!data.results || data.results.length === 0) {
      throw new Error("No matching place found");
    }
    const r = data.results[0];
    return {
      name: [r.name, r.admin1, r.country_code].filter(Boolean).join(", "),
      country: r.country || r.country_code,
      lat: r.latitude,
      lon: r.longitude,
    };
  }

  async function fetchHourly(lat, lon) {
    // Fetch precipitation, probability, temperature and humidity
    const url =
      `https://api.open-meteo.com/v1/forecast` +
      `?latitude=${lat}&longitude=${lon}` +
      `&hourly=precipitation,precipitation_probability,temperature_2m,relativehumidity_2m` +
      `&forecast_days=1&timezone=auto`;
    const res = await fetch(url);
    if (!res.ok) throw new Error("Forecast fetch failed");
    const data = await res.json();
    return data?.hourly || null;
  }

  function findStartIndex(timesISO = []) {
    const now = Date.now();
    for (let i = 0; i < timesISO.length; i++) {
      if (new Date(timesISO[i]).getTime() >= now) return i;
    }
    return Math.max(0, timesISO.length - 1);
  }

  function analyzeRainRisk(hourlyData) {
    if (!hourlyData?.time?.length) return null;

    const { time, precipitation = [], precipitation_probability = [] } = hourlyData;

    const start = findStartIndex(time);
    const end = Math.min(start + LOOKAHEAD_HOURS, time.length - 1);

    let earliestIdx = -1;
    let highestProb = 0;
    let highestPrecip = 0;

    for (let i = start; i <= end; i++) {
      const mm = precipitation[i] ?? 0;
      const prob = precipitation_probability[i] ?? 0;

      if (mm > highestPrecip) highestPrecip = mm;
      if (prob > highestProb) highestProb = prob;

      const likely = mm >= 0.2 || prob >= 50;
      if (likely && earliestIdx === -1) earliestIdx = i;
    }

    let risk = "Low";
    if (highestProb >= 70 || highestPrecip >= 1.0) risk = "High";
    else if (highestProb >= 50 || highestPrecip >= 0.2) risk = "Moderate";

    return {
      startIndex: start,
      endIndex: end,
      earliestLikelyIndex: earliestIdx,
      highestProbability: highestProb,
      highestPrecipMM: highestPrecip,
      risk,
    };
  }

  function fmtHour(iso) {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  /* --------------------- ML Backend Call --------------------- */

  async function callMlBackend({ hourlyData, tempOverride, turbidityOverride }) {
    if (!hourlyData) return;
    setMlLoading(true);
    setContaminationProbability(null);
    try {
      const { time = [], precipitation = [], temperature_2m = [], relativehumidity_2m = [] } = hourlyData;
      const start = findStartIndex(time);
      const end = Math.min(start + LOOKAHEAD_HOURS, time.length - 1);

      // rainfall sum over the lookahead window (mm)
      let rainfallSum = 0;
      for (let i = start; i <= end; i++) rainfallSum += (precipitation[i] ?? 0);

      const apiTemp = temperature_2m?.[start] ?? (temperature_2m?.[0] ?? 25);
      const apiHumidity = relativehumidity_2m?.[start] ?? (relativehumidity_2m?.[0] ?? 70);

      const temperature = (tempOverride !== "" && !isNaN(Number(tempOverride)))
        ? Number(tempOverride)
        : Math.round(apiTemp * 10) / 10;

      const humidity = Math.round(apiHumidity);

      const turbidity = (turbidityOverride !== "" && !isNaN(Number(turbidityOverride)))
        ? Number(turbidityOverride)
        : Math.round(20 + Math.random() * 180); // dummy estimate if user didn't provide

      // POST to backend
      const resp = await fetch(BACKEND_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rainfall: Math.round(rainfallSum * 10) / 10,
          temperature,
          humidity,
          turbidity,
        }),
      });

      if (!resp.ok) {
        const text = await resp.text();
        throw new Error("ML backend error: " + text);
      }

      const json = await resp.json();
      // contamination_probability is percent (0-100) from backend
      setContaminationProbability(json.contamination_probability);
    } catch (err) {
      console.error(err);
      setError("Could not get probability from ML backend. Please ensure backend is running.");
    } finally {
      setMlLoading(false);
    }
  }

  /* --------------------- Actions --------------------- */

  async function handleSearch(e) {
    e?.preventDefault?.();
    setError("");
    setLoading(true);
    setContaminationProbability(null);
    try {
      const p = await geocodeByName(query);
      setPlace(p);
      const h = await fetchHourly(p.lat, p.lon);
      setHourly(h);

      // call ML backend using user inputs (if provided)
      await callMlBackend({
        hourlyData: h,
        tempOverride: userTemperature,
        turbidityOverride: userTurbidity,
      });
    } catch (err) {
      setError(err.message || "Something went wrong");
      setPlace(null);
      setHourly(null);
      setContaminationProbability(null);
    } finally {
      setLoading(false);
    }
  }

  async function useMyLocation() {
    setError("");
    if (!("geolocation" in navigator)) {
      setError("Geolocation not available in this browser.");
      return;
    }
    setLoading(true);
    setContaminationProbability(null);

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { latitude, longitude } = pos.coords;
          setPlace({
            name: `Your location (${latitude.toFixed(3)}, ${longitude.toFixed(3)})`,
            country: "",
            lat: latitude,
            lon: longitude,
          });

          const h = await fetchHourly(latitude, longitude);
          setHourly(h);

          setQuery(""); // clear search input
          await callMlBackend({
            hourlyData: h,
            tempOverride: userTemperature,
            turbidityOverride: userTurbidity,
          });
        } catch (err) {
          setError(err.message || "Could not fetch weather for your location.");
        } finally {
          setLoading(false);
        }
      },
      (geoErr) => {
        setLoading(false);
        setError(geoErr.message || "Could not get your location.");
      }
    );
  }

  /* --------------------- Derived view state --------------------- */

  const analysis = useMemo(() => analyzeRainRisk(hourly), [hourly]);

  const nextRainText = useMemo(() => {
    if (!analysis || !hourly?.time) return null;
    const i = analysis.earliestLikelyIndex;
    if (i === -1) return "No likely rain in the next couple of hours.";
    const t = hourly.time[i];
    return `Rain likely around ${fmtHour(t)} (within ~${LOOKAHEAD_HOURS}h).`;
  }, [analysis, hourly]);

  useEffect(() => {
    // initial load: check default city once
    handleSearch().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* --------------------- UI --------------------- */

  return (
    <div className="min-h-screen bg-[#0b1020] text-white flex items-center justify-center p-4">
      <div className="w-full max-w-2xl">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold">Rain & Contamination Risk</h1>
          <p className="opacity-80 text-sm">
            Checks the next {LOOKAHEAD_HOURS} hours, calls the ML model, and shows contamination probability.
          </p>
        </header>

        <form onSubmit={handleSearch} className="bg-white/5 rounded-2xl p-4 flex gap-3 items-center">
          <input
            className="flex-1 bg-transparent border border-white/15 rounded-xl px-3 py-2 outline-none"
            placeholder="Search city (e.g., Mumbai)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 transition" disabled={loading}>
            {loading ? "Checking..." : "Check"}
          </button>
          <button type="button" onClick={useMyLocation} className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 transition" disabled={loading}>
            Use my location
          </button>
        </form>

        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
          <div>
            <label className="text-sm opacity-80">Temperature (°C) — input to override API</label>
            <input
              value={userTemperature}
              onChange={(e) => setUserTemperature(e.target.value)}
              placeholder="e.g., 30"
              className="ml-2 px-2 py-1 rounded-lg text-black"
            />
          </div>
          <div>
            <label className="text-sm opacity-80">Turbidity (NTU) — sensor / manual</label>
            <input
              value={userTurbidity}
              onChange={(e) => setUserTurbidity(e.target.value)}
              placeholder="e.g., 50"
              className="ml-2 px-2 py-1 rounded-lg text-black"
            />
          </div>
        </div>

        {error && (
          <div className="mt-4 p-3 rounded-xl bg-red-500/15 border border-red-500/30">
            {error}
          </div>
        )}

        {place && hourly && analysis && (
          <section className="mt-6 space-y-4">
            <div className="rounded-2xl p-5 bg-white/5 border border-white/10">
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="text-lg font-medium">{place.name}</h2>
                <span className={`text-xs px-2 py-1 rounded-lg border ${
                  analysis.risk === "High" ? "bg-red-500/20 border-red-500/40"
                  : analysis.risk === "Moderate" ? "bg-yellow-500/20 border-yellow-500/40"
                  : "bg-emerald-500/20 border-emerald-500/40"
                }`}>Weather risk: {analysis.risk}</span>
              </div>

              <p className="mt-2 opacity-90">{nextRainText}</p>

              <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                <div className="rounded-xl p-3 bg-white/5 border border-white/10">
                  <div className="opacity-70">Highest rain (next {LOOKAHEAD_HOURS}h)</div>
                  <div className="text-xl">{analysis.highestPrecipMM.toFixed(1)} mm</div>
                </div>

                <div className="rounded-xl p-3 bg-white/5 border border-white/10">
                  <div className="opacity-70">{contaminationProbability !== null ? "Contamination probability" : "Highest probability (weather)"}</div>
                  <div className="text-xl">
                    {mlLoading ? "Checking..." : (contaminationProbability !== null ? `${contaminationProbability}%` : `${analysis.highestProbability}%`)}
                  </div>
                </div>

                <div className="rounded-xl p-3 bg-white/5 border border-white/10">
                  <div className="opacity-70">Window checked</div>
                  <div className="text-xl">{fmtHour(hourly.time[analysis.startIndex])} – {fmtHour(hourly.time[analysis.endIndex])}</div>
                </div>
              </div>

              {/* Model verdict summary */}
              {contaminationProbability !== null && (
                <div className="mt-4">
                  <div className="opacity-70 text-sm">Model contamination probability</div>
                  <div className="text-2xl font-semibold">{contaminationProbability}%</div>
                  <div className="mt-2">
                    {contaminationProbability > 70 ? (
                      <div className="text-red-400">HIGH risk — follow emergency precautions.</div>
                    ) : contaminationProbability > 50 ? (
                      <div className="text-yellow-300">Moderate risk — take precautions.</div>
                    ) : (
                      <div className="text-green-300">Low risk.</div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Contamination caution section */}
            {contaminationProbability !== null && contaminationProbability > 50 && (
              <div className="rounded-2xl p-5 bg-red-500/10 border border-red-500/30">
                <h3 className="text-lg font-semibold mb-3">⚠️ Contamination caution</h3>
                <ul className="list-disc list-inside space-y-1 text-sm">
                  <li><strong>Cover/storage:</strong> keep drinking water containers sealed.</li>
                  <li><strong>Drainage:</strong> clear inlets; avoid runoff entering storage.</li>
                  <li><strong>Disinfection:</strong> if using collected water, chlorinate/boil.</li>
                  <li><strong>Hazardous materials:</strong> keep chemicals under cover.</li>
                </ul>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

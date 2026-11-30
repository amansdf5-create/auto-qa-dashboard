async function connectLiveSheet() {
  const url = "https://docs.google.com/spreadsheets/d/1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ/edit?usp=drivesdk";
  console.log("Connecting to:", url);
  
  const res = await fetch("http://localhost:5000/api/live-sheet/connect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, autoSyncMinutes: 5 })
  });

  const data = await res.json();
  console.log("Response status:", res.status);
  console.log("Response body:", data);

  const status = await fetch("http://localhost:5000/api/live-sheet/status").then(r => r.json());
  console.log("Current Status:", status);
}

connectLiveSheet().catch(console.error);

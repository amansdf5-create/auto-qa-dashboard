(async () => {
  const res = await fetch("http://localhost:5000/api/sheets-from-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://docs.google.com/spreadsheets/d/1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A/edit?usp=drivesdk"
    })
  });
  console.log("Status:", res.status);
  const data = await res.json();
  console.log("Response:", data);
})();

(async () => {
  const path = require("path");
  const target = path.join(__dirname, "..", "downloads", "sheet_1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A.xlsx");
  const res = await fetch("http://localhost:5000/api/segments/add", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "test-presales-tab",
      name: "Test Presales Tab",
      sheetName: "Presales - Male (1)",
      sheetUrl: "https://docs.google.com/spreadsheets/d/1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A/edit",
      filePath: target,
      category: "Presales",
      gender: "Male"
    })
  });
  console.log("Status:", res.status);
  const data = await res.json();
  console.log("Response:", data);
})();

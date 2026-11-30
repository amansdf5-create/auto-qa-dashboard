async function test() {
  const health = await fetch("http://localhost:5000/api/health").then(r => r.json());
  console.log("Health:", health);

  const segments = await fetch("http://localhost:5000/api/segments").then(r => r.json());
  console.log("Segments count:", segments.length);
  console.log("Segments:", segments.map(s => `${s.id} (${s.name}): ${s.totalCalls} calls, Acc: ${s.overallAccuracy}%`));

  const data = await fetch("http://localhost:5000/api/data?segment=o1-male&pageSize=2").then(r => r.json());
  console.log("O1 Male Summary:", data.summary);
  console.log("Vertical params count:", data.verticalAccuracy.length);
  console.log("First param:", data.verticalAccuracy[0]);

  const firstCallId = data.callsPagination.items[0].id;
  console.log("Testing Call Detail for ID:", firstCallId);
  const call = await fetch(`http://localhost:5000/api/call/o1-male/${firstCallId}`).then(r => r.json());
  console.log(`Call ${call.callId} params:`, call.parameters.length, "Reasoning length:", call.reasoning.length);

  // Test toggling transcript error on first param
  const pName = call.parameters[0].name;
  console.log(`Toggling transcript error for param: "${pName}"...`);
  const toggleRes = await fetch("http://localhost:5000/api/transcript-error/toggle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ segmentId: "o1-male", callId: firstCallId, paramName: pName, isError: true })
  }).then(r => r.json());
  console.log("Toggle Result:", toggleRes);

  // Test Adding a new segment (e.g. O5 Male pointing to sheet 'New - Month 1')
  console.log("Testing Adding a New Segment 'O5 Male'...");
  const addRes = await fetch("http://localhost:5000/api/segments/add", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "o5-male",
      name: "O5 Male",
      sheetName: "New - Month 1",
      category: "Month 5",
      gender: "Male"
    })
  }).then(r => r.json());
  console.log("Add Segment Result:", addRes);

  const newSegments = await fetch("http://localhost:5000/api/segments").then(r => r.json());
  console.log("New Segments count:", newSegments.length, newSegments.map(s => s.name));
}

test().catch(console.error);

async function testStatic() {
  const html = await fetch("http://localhost:5000/").then(r => r.text());
  console.log("HTML length:", html.length, "Has Applify:", html.includes("Applify"));
  const js = await fetch("http://localhost:5000/app.js").then(r => r.text());
  console.log("app.js length:", js.length);
  const css = await fetch("http://localhost:5000/styles.css").then(r => r.text());
  console.log("styles.css length:", css.length);
}
testStatic().catch(console.error);

async function checkLiveStatus() {
  const r = await fetch("http://localhost:5000/api/live-sheet/status").then(res => res.json());
  console.log("Live Sheet Status:", r);
}
checkLiveStatus().catch(console.error);

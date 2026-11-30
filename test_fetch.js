async function testDirectFetch() {
  const sheetId = "1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ";
  const exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
  console.log("Fetching export url:", exportUrl);

  try {
    const res = await fetch(exportUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
      },
      redirect: "follow"
    });
    console.log("Status:", res.status, res.statusText);
    console.log("Content-Type:", res.headers.get("content-type"));
    console.log("Content-Length:", res.headers.get("content-length"));
    console.log("Final URL:", res.url);
    if (!res.ok) {
      const text = await res.text();
      console.log("Response text preview:", text.slice(0, 300));
    } else {
      const buf = await res.arrayBuffer();
      console.log("Downloaded bytes:", buf.byteLength);
    }
  } catch (err) {
    console.error("Fetch error:", err);
  }
}

testDirectFetch();

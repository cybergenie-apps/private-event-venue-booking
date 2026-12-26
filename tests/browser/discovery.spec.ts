import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

test("public pages describe their own purpose and private routes stay out of search",async ({page,request}) => {
  const landing=await request.get("/");
  expect(landing.ok()).toBeTruthy();
  const landingHtml=await landing.text();
  expect(landingHtml).toContain("<title>Private Event Venue Booking | Cyber Genie</title>");
  expect(landingHtml).toContain("Manage private events from the first inquiry");
  expect(landingHtml).not.toContain("noindex");

  const inquiry=await request.get("/request?mode=package");
  expect(inquiry.ok()).toBeTruthy();
  const inquiryHtml=await inquiry.text();
  expect(inquiryHtml).toContain("<title>Request a Private Event | Venue Booking</title>");
  expect(inquiryHtml).toContain("Share your preferred date, guest count, and event plans");
  expect(inquiryHtml).not.toContain("noindex");
  await page.goto("/request?mode=package");
  await expect(page.getByRole("heading",{name:"Reserve a package"})).toBeVisible();

  for (const path of ["/sign-in","/signing/synthetic-placeholder","/portal/synthetic-placeholder","/workspace","/workspace/print"]) {
    const response=await request.get(path);
    expect(response.ok(),path).toBeTruthy();
    expect(await response.text(),path).toMatch(/<meta name="robots" content="noindex, nofollow"\s*\/?\s*>/);
  }
  const embed=await request.get("/embed");
  expect(embed.status()).toBe(400);
  expect(embed.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  const demo=JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {ids:{site:string}};
  const widget=await request.get("/embed",{params:{location:demo.ids.site}});
  expect(widget.ok()).toBeTruthy();
  expect(widget.headers()["x-robots-tag"]).toBe("noindex, nofollow");
});

// Target: apps/api/test/special-addresses.test.ts
import { describe, expect, test } from "vitest";
import { createPageFetcher, PageError } from "../src/fetch-page.ts";

const URL_ = "https://recipes.example.com/toast";

/** A fetcher whose host resolves to `addresses`, counting the requests it makes. */
function fake(addresses: string[]) {
  const requests: string[] = [];
  const fetchPage = createPageFetcher({
    lookup: () => Promise.resolve(addresses),
    fetch: (url) => {
      requests.push(url);
      return Promise.resolve(new Response("<html></html>"));
    },
  });
  return { fetchPage, requests };
}

describe("addresses the page fetcher connects to", () => {
  test.each([
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.1",
    "203.0.113.1",
    "255.255.255.255",
    "64:ff9b::10.0.0.1",
    "64:ff9b::7f00:1",
    "64:ff9b:1::808:808",
    "2002:0a00:0001::1",
    "2002:7f00:0001::",
    "::10.0.0.1",
    "::7f00:1",
    "::ffff:198.18.0.1",
    "100::1",
    "2001::1",
    "2001:2::1",
    "2001:db8::1",
    "3fff::1",
    "5f00::1",
    "4000::1",
    "fec0::1",
  ])("refuses %s before any request", async (address) => {
    const { fetchPage, requests } = fake([address]);
    await expect(fetchPage(URL_)).rejects.toThrow(PageError);
    await expect(fetchPage(URL_)).rejects.toThrow("the address isn't a public web page");
    expect(requests).toEqual([]);
  });

  test("refuses a host that resolves to nothing", async () => {
    const { fetchPage, requests } = fake([]);
    await expect(fetchPage(URL_)).rejects.toThrow(PageError);
    expect(requests).toEqual([]);
  });

  test.each([
    "93.184.216.34",
    "192.0.1.1",
    "198.17.255.255",
    "198.20.0.1",
    "2606:2800:220:1:248:1893:25c8:1946",
    "2001:4860:4860::8888",
    "64:ff9b::8.8.8.8",
    "2002:0808:0808::1",
  ])("connects to %s", async (address) => {
    const { fetchPage, requests } = fake([address]);
    await expect(fetchPage(URL_)).resolves.toBe("<html></html>");
    expect(requests).toEqual([URL_]);
  });
});

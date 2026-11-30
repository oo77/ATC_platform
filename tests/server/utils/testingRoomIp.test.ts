import { describe, expect, it } from "vitest";
import { compareIp, isPrivateIp, resolveClientIp } from "../../../server/utils/testingRoomIp";

const noHeaders = () => null;

describe("resolveClientIp", () => {
  it("берёт адрес TCP-соединения, если прокси нет", () => {
    expect(resolveClientIp("::ffff:192.168.31.20", noHeaders)).toBe("192.168.31.20");
  });

  it("не верит X-Forwarded-For от компьютера из сети", () => {
    const xff = (name: string) => (name === "x-forwarded-for" ? "192.168.31.99" : null);
    expect(resolveClientIp("192.168.31.20", xff)).toBe("192.168.31.20");
  });

  it("за локальным прокси берёт адрес, дописанный прокси", () => {
    const xff = (name: string) => (name === "x-forwarded-for" ? "10.0.0.5, 192.168.31.20" : null);
    expect(resolveClientIp("127.0.0.1", xff)).toBe("192.168.31.20");
  });

  it("npm run dev: без адреса соединения (unix-сокет прокси Nuxt) берёт X-Forwarded-For", () => {
    const xff = (name: string) => (name === "x-forwarded-for" ? "192.168.31.20" : null);
    expect(resolveClientIp(undefined, xff)).toBe("192.168.31.20");
  });

  it("без адреса и без заголовка возвращает пустую строку", () => {
    expect(resolveClientIp(undefined, noHeaders)).toBe("");
  });
});

describe("isPrivateIp / compareIp", () => {
  it("узнаёт локальные сети", () => {
    expect(isPrivateIp("192.168.31.20")).toBe(true);
    expect(isPrivateIp("172.20.1.1")).toBe(true);
    expect(isPrivateIp("8.8.8.8")).toBe(false);
  });

  it("сортирует IP по числам, а не по строкам", () => {
    expect(["192.168.31.10", "192.168.31.2"].sort(compareIp)).toEqual(["192.168.31.2", "192.168.31.10"]);
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import { PushNotificationCoordinator } from "../src/notifications/push-notification-coordinator.ts";

for (const first of ["navigation", "bootstrap"])
  test(
    "cold local notification waits for authenticated navigation (first=" +
      first +
      ")",
    async () => {
      const target = {
        id: "server",
        url: "https://chat.example",
        userId: "alice",
      };
      const identity = { accountId: "account", generation: 1, target };
      let navigation = false,
        bootstrap = false,
        pathname = "/",
        clears = 0;
      const navigated: string[] = [];
      const coordinator = new PushNotificationCoordinator({
        clearLastResponse: () => {
          clears++;
        },
        consumeRoute: async () => {},
        enqueueRoute: async () => {},
        isMissingRouteError: () => false,
        loadDelegation: async () => null,
        loadRoutes: async () => [],
        replaceRoutes: async () => {},
        resolveRoute: async () =>
          assert.fail("a local notification must not request a private route"),
      });
      const response = {
        identifier: "cold-local",
        date: Date.now(),
        data: {
          accountId: identity.accountId,
          generation: 1,
          conversationId: "conversation",
          serverId: target.id,
          serverUrl: target.url,
          userId: target.userId,
        },
      };
      const deliver = () =>
        coordinator.handleResponse({
          response,
          identity,
          isCurrent: (value) => value === identity,
          canNavigateLocal: () =>
            navigation && bootstrap && pathname !== "/" && pathname !== "/init",
          navigateLocal: (id) => {
            navigated.push(id);
          },
        });
      await deliver();
      if (first === "navigation") navigation = true;
      else bootstrap = true;
      await deliver();
      assert.deepEqual(navigated, []);
      navigation = bootstrap = true;
      pathname = "/init";
      await deliver();
      assert.equal(clears, 0);
      pathname = "/messages";
      await deliver();
      await deliver();
      assert.deepEqual(navigated, ["conversation"]);
      assert.equal(clears, 1);
    },
  );

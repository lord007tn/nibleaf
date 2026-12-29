---
title: Install the agent
excerpt: Run Acme Relay on one machine.
deprecated: false
hidden: false
icon: far fa-rocket
metadata:
  title: Install Acme Relay
  description: How to install the agent.
  robots: index
next:
  description: What to do next
  pages:
    - type: basic
      slug: webhooks
      title: Receive webhooks
---

Your key is <<apiKey>> and you are {user.name}.

<Callout icon="📘" theme="info">
  ### Before you start

  You need an API key.
</Callout>

> 🚧 Keep the key private
>
> Never commit it.

> ❗️ Do not skip backups

```shell npm
npm install relay
```
```shell pnpm
pnpm add relay
```

<Image src="https://files.readme.io/1a2b3c-dashboard.png" alt="Agent dashboard" caption="The dashboard" align="center" />

![Settings](https://files.readme.io/4d5e6f-settings.png)

## Check the agent

See [retries](doc:retries#back-off), [create an event](ref:createevent) and [limits](https://docs.example.com/docs/limits).

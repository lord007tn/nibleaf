---
description: Install the agent on one machine.
tags:
  - setup
---

# Install the Acme Relay agent

{% hint style="info" %}
You need an API key.
{% endhint %}

{% hint style="danger" %}
Never share the key.
{% endhint %}

{% tabs %}
{% tab title="npm" %}
Run it with npm.
{% endtab %}

{% tab title="Docker" %}
Run it with Docker.
{% endtab %}
{% endtabs %}

{% stepper %}
{% step %}
### Download the agent

Get the latest build.
{% endstep %}

{% step %}
### Start it

Run the binary.
{% endstep %}
{% endstepper %}

{% code title="relay.yaml" overflow="wrap" lineNumbers="true" %}
```yaml
retries: 3
```
{% endcode %}

<figure><img src="../.gitbook/assets/dashboard (1).png" alt="Agent dashboard" width="375"><figcaption><p>The dashboard</p></figcaption></figure>

## Check the agent

The current version is <code class="expression">space.vars.version</code>.

{% include "../.gitbook/includes/support.md" %}

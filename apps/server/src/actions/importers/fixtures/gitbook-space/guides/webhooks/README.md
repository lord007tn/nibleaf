# Receive webhooks

{% if visitor.claims.plan == "pro" %}
Pro accounts get 10 endpoints.
{% endif %}

{% openapi src="https://api.example.com/openapi.json" path="/events" method="post" %}
[openapi.json](https://api.example.com/openapi.json)
{% endopenapi %}

{% openapi-operation spec="relay" path="/hooks" method="get" %}
[OpenAPI relay](https://api.example.com/openapi.json)
{% endopenapi-operation %}

See [billing](https://app.gitbook.com/s/AbC123/billing), [a lost page](missing.md) and [the old name](/broken/pages/xyz).

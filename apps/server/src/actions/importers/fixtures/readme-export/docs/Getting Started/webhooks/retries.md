---
title: 'Retries: how they work'
hidden: false
---

## Back off

<Table align={["left","left"]}>
  <thead>
    <tr>
      <th>
        Try
      </th>

      <th>
        Wait
      </th>
    </tr>
  </thead>

  <tbody>
    <tr>
      <td>
        1
      </td>

      <td>
        `5s`
      </td>
    </tr>
  </tbody>
</Table>

<HTMLBlock>{`
<p class="big">Still failing?</p>
`}</HTMLBlock>

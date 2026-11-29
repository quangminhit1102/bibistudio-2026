export function passwordRequirements(value: string, username = "") {
  return [
    { met: [...value].length >= 12, text: "Ít nhất 12 ký tự" },
    {
      met: new TextEncoder().encode(value).length <= 72,
      text: "Tối đa 72 byte UTF-8",
    },
    {
      met: /\p{Lu}/u.test(value) && /\p{Ll}/u.test(value),
      text: "Có chữ hoa và chữ thường",
    },
    { met: /\p{Nd}/u.test(value), text: "Có chữ số" },
    { met: /[\p{P}\p{S}]/u.test(value), text: "Có ký tự đặc biệt" },
    ...(username.trim()
      ? [
          {
            met: !value.toLowerCase().includes(username.trim().toLowerCase()),
            text: "Không chứa tên tài khoản",
          },
        ]
      : []),
  ];
}

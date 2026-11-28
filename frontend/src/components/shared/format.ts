export const message = (error: unknown) =>
  error instanceof Error
    ? error.message
    : 'Could not reach the server. Please try again.'

export const dateTime = (value: string) =>
  new Date(value).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

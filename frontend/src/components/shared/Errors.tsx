export default function Errors({ errors }: { errors: string[] }) {
  if (!errors.length) return null

  const seen = new Map<string, number>()

  return (
    <div className="error" role="alert">
      {errors.map((error) => {
        const count = seen.get(error) ?? 0
        seen.set(error, count + 1)
        return <div key={count ? `${error}-${count}` : error}>{error}</div>
      })}
    </div>
  )
}

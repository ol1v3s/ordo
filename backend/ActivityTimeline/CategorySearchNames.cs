namespace BudgetPlanner.ActivityTimeline;

/// <summary>
/// The names search accepts for each built-in category, keyed by stored value. The English and
/// Spanish names mirror the web <c>activity:categories.*</c> and iOS <c>category.*</c> catalogs;
/// a test keeps them in step. Search only: stored values do not change.
/// </summary>
internal static class CategorySearchNames
{
    public static IReadOnlyDictionary<string, string[]> ByKey { get; } = new Dictionary<string, string[]>
    {
        ["food"] = ["Groceries", "Supermercado"],
        ["transport"] = ["Transport", "Transporte"],
        ["bills"] = ["Bills", "Servicios"],
        ["entertainment"] = ["Entertainment", "Entretenimiento"],
        ["other"] = ["Other", "Otra"],
        // The unaccented spelling is an extra name; search does not fold accents in general.
        ["uncategorized"] = ["Uncategorized", "Sin categoría", "Sin categoria"],
    };

    /// <summary>The stored keys with a name that contains the already lower-cased term.</summary>
    public static string[] KeysMatching(string term) => ByKey
        .Where(entry => entry.Value.Any(name => name.ToLowerInvariant().Contains(term, StringComparison.Ordinal)))
        .Select(entry => entry.Key)
        .ToArray();
}

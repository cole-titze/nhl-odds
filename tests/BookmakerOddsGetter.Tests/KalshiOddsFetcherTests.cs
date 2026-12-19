using FluentAssertions;

namespace BookmakerOddsGetter.Tests;

[TestClass]
public class KalshiOddsFetcherTests
{
    private static readonly DateTime Now = new(2026, 12, 15, 12, 15, 0, DateTimeKind.Utc);

    private static readonly Dictionary<int, DateTime> Games = new()
    {
        [1] = Now.AddHours(11),  // tonight
        [2] = Now.AddHours(12),  // tonight
        [3] = Now.AddDays(2),    // later, Kalshi has no market yet
    };

    [TestMethod]
    public void SlateHasNoOdds_TonightsGamesWithoutOdds_IsTrue()
    {
        KalshiOddsFetcher.SlateHasNoOdds(Games, [], Now).Should().BeTrue();
    }

    [TestMethod]
    public void SlateHasNoOdds_OnlyLaterGamesMatched_IsTrue()
    {
        KalshiOddsFetcher.SlateHasNoOdds(Games, [3], Now).Should().BeTrue();
    }

    [TestMethod]
    public void SlateHasNoOdds_SomeOfTonightsGamesMatched_IsFalse()
    {
        KalshiOddsFetcher.SlateHasNoOdds(Games, [2], Now).Should().BeFalse();
    }

    [TestMethod]
    public void SlateHasNoOdds_NoGamesTonight_IsFalse()
    {
        var offDay = new Dictionary<int, DateTime> { [3] = Now.AddDays(2) };

        KalshiOddsFetcher.SlateHasNoOdds(offDay, [], Now).Should().BeFalse();
    }
}

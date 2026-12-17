import Navbar from "../components/Navbar";
import Hero from "../components/Hero";
import Features from "../components/Features";
import Security from "./Security";
import Footer from "../components/Footer";

const HomeLanding = () => {
  return (
    <>
      <Navbar />

      <main>
        <section id="home">
          <Hero />
        </section>

        <Features />

        <section id="security">
          <Security />
        </section>
      </main>

      <Footer />
    </>
  );
};

export default HomeLanding;

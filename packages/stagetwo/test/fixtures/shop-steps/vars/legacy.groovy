import com.shop.Util
def call(Map config = [:]) {
  sh 'make'
  for (f in ['a', 'b']) { echo f }
}
